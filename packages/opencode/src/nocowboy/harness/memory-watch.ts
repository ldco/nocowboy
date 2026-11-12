/**
 * Memory watchdog as an event, not a poll (ADR-013, ADR-014).
 *
 * The supervisor used to read `memory.stat` every 2 s and SIGTERM the child at
 * 85% of its cap. That killed healthy work. Removing it entirely left the
 * kernel's SIGKILL as the only stop, and SIGKILL cannot flush anything.
 *
 * This module restores a *saving* stop without a timer: a child process (this
 * same binary, re-entered with `__memory_watch__`) waits on the scope's PSI
 * trigger with `poll()`. `poll()` is the kernel's own event notification; the
 * loop below blocks until the kernel reports a stall, so nothing reads a clock.
 * `poll` comes from libc through Bun's built-in FFI — no extra binary, no
 * native addon, no compiler at install time.
 *
 * On a stall the anon figure decides:
 * - 95% of this instance's share → SIGUSR2: the app releases caches and keeps
 *   running (ADR-013 handler);
 * - 99% of the share → SIGTERM: graceful exit so the session is flushed, then
 *   the supervisor restarts it with `--session`.
 *
 * The 30 s poll timeout is not a polling period: it exists only to notice that
 * the watched process died, so the watcher does not outlive its child.
 */
import fs from "node:fs"
import path from "node:path"
import { dlopen, FFIType } from "bun:ffi"
import { trace } from "./trace" // nocowboy_change - HARNESS_TRACE diagnostics
import { rebalanceMemory, SUPERVISOR_MARKER } from "./share"

export const WATCH_MARKER = "__memory_watch__"
/** Release caches and stay alive. */
export const WARN_RATIO = 0.95
/** Save and leave before the kernel SIGKILLs us. */
export const SAVE_RATIO = 0.99
/** Do not repeat the warning signal more often than this. */
export const WARN_INTERVAL_MS = 60_000
/** Lifecycle check only: wake up to notice a dead child, not to read memory. */
export const WATCH_LIFECYCLE_TIMEOUT_MS = 30_000
/** PSI trigger: report a stall once 100 ms of the last 2 s were lost to memory. */
export const PSI_TRIGGER = "some 100000 2000000"
// asm-generic/poll.h: POLLIN=1, POLLPRI=2, POLLOUT=4, POLLERR=8, POLLHUP=16,
// POLLNVAL=32. The previous value for POLLPRI was 0x0008 (POLLERR), so PSI
// never woke the watcher at all.
export const POLLIN = 0x0001
export const POLLPRI = 0x0002
export const POLLERR = 0x0008
export const POLLHUP = 0x0010
export const POLLNVAL = 0x0020
/** A pidfd that reports any of these is finished. */
export const POLL_DEAD = POLLIN | POLLERR | POLLHUP | POLLNVAL
/** x86_64 `pidfd_open`: an fd that becomes readable when the process exits. */
export const SYS_PIDFD_OPEN = 434
export { SUPERVISOR_MARKER } from "./share"

export type PressureAction = "none" | "warn" | "save"

/** Classify a pressure reading against this instance's throttle share. */
export function decidePressure(anonBytes: number, shareBytes: number): PressureAction {
  if (!Number.isFinite(anonBytes) || !Number.isFinite(shareBytes) || shareBytes <= 0) return "none"
  if (anonBytes >= shareBytes * SAVE_RATIO) return "save"
  if (anonBytes >= shareBytes * WARN_RATIO) return "warn"
  return "none"
}

function readAnon(statPath: string): number | undefined {
  try {
    const text = fs.readFileSync(statPath, "utf8")
    for (const line of text.split("\n")) {
      const fields = line.trim().split(/\s+/)
      if (fields[0] !== "anon" || fields.length < 2) continue
      const value = Number(fields[1])
      if (Number.isFinite(value) && value >= 0) return value
    }
  } catch {
    // The scope can disappear mid-read; the watcher then exits on its next pass.
  }
  return undefined
}

/**
 * This instance's current throttle share, read from the scope on every event.
 *
 * `argv[1]` is the share at spawn time. A neighbour that starts (or exits)
 * rebalances the whole slice, so that value can describe a cap the scope no
 * longer has — measured 2026-11-12: watcher threshold 13.3 GiB against a live
 * `memory.high` of 6.65 GiB, with `memory.events high` already at 5823. A stale
 * threshold either never fires (the product is throttled instead) or fires at a
 * cap that no longer exists, so the event reads the kernel's value first.
 */
export function readShare(selfScope: string | undefined, fallback: number): number {
  if (!selfScope) return fallback
  try {
    const raw = fs.readFileSync(path.join(selfScope, "memory.high"), "utf8").trim()
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? value : fallback
  } catch {
    return fallback
  }
}

export interface ScopeProcs {
  scope: string
  pids: number[]
}

/**
 * Supervisor pids of the *other* instances in the slice.
 *
 * The watcher needs them to watch for a neighbour's death with `pidfd`, so a
 * survivor can re-balance the moment another supervisor disappears — including
 * a `kill -9` that skips the supervisor's own exit path (measured 2026-11-11:
 * the survivor stayed on `pool/2` because nobody returned the share).
 *
 * A scope counts only when it holds a supervisor, the same rule the launcher
 * uses, so an orphaned MCP proxy is not treated as an instance.
 */
export function pickSiblingPids(input: {
  selfScope: string
  scopes: ScopeProcs[]
  readsSupervisor: (pid: number) => boolean
  selfPid: number
}): number[] {
  const pids: number[] = []
  for (const scope of input.scopes) {
    if (path.resolve(scope.scope) === path.resolve(input.selfScope)) continue
    for (const pid of scope.pids) {
      if (pid === input.selfPid) continue
      if (input.readsSupervisor(pid)) pids.push(pid)
    }
  }
  return pids
}

/** Read scope directories and their pids from the slice. Best effort. */
export function readSliceProcs(dir: string): ScopeProcs[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".scope"))
      .map((entry) => {
        const scope = path.join(dir, entry.name)
        let pids: number[] = []
        try {
          pids = fs
            .readFileSync(path.join(scope, "cgroup.procs"), "utf8")
            .split("\n")
            .map((line) => Number(line.trim()))
            .filter((pid) => Number.isFinite(pid) && pid > 0)
        } catch {
          pids = []
        }
        return { scope, pids }
      })
  } catch {
    return []
  }
}

function readsSupervisor(pid: number): boolean {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(SUPERVISOR_MARKER)
  } catch {
    return false
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function openPoll() {
  return dlopen("libc.so.6", {
    poll: { args: [FFIType.ptr, FFIType.u64, FFIType.i32], returns: FFIType.i32 },
    syscall: { args: [FFIType.i64, FFIType.i64, FFIType.i64], returns: FFIType.i64 },
  })
}

/**
 * `poll` events for a slot: PSI is a priority-readable file (POLLPRI), a pidfd
 * signals process death as readable data (POLLIN). Using POLLPRI for a pidfd
 * works on some kernels by accident and not on others.
 */
export function pollEventsFor(index: number): number {
  return index === 0 ? POLLPRI : POLLIN
}

/** pidfd for a live process, or undefined when the syscall is unavailable. */
export function openPidfd(libc: ReturnType<typeof openPoll>, pid: number): number | undefined {
  try {
    const fd = Number(libc.symbols.syscall(SYS_PIDFD_OPEN, pid, 0))
    return Number.isFinite(fd) && fd >= 0 ? fd : undefined
  } catch {
    return undefined
  }
}

/** Entry point when the binary is re-entered with `__memory_watch__`. */
export async function watchMain(argv: readonly string[]): Promise<number> {
  const pid = Number(argv[0])
  const shareBytes = Number(argv[1])
  const pressurePath = argv[2]
  const statPath = argv[3]
  const slicePath = argv[4]
  const poolBytes = Number(argv[5])
  const selfScope = argv[6]
  if (!Number.isFinite(pid) || pid <= 0 || !Number.isFinite(shareBytes) || !pressurePath || !statPath) {
    console.error("harness: memory watcher: bad argv")
    return 2
  }

  trace("watcher:start", { pid, shareBytes, pressurePath, statPath, slicePath, poolBytes, selfScope })

  let libc: ReturnType<typeof openPoll>
  try {
    libc = openPoll()
  } catch (error) {
    // No FFI: run without a graceful stop rather than refusing to start the app.
    console.error(`harness: memory watcher unavailable: ${error instanceof Error ? error.message : error}`)
    trace("watcher:exit", { reason: "ffi-unavailable" })
    return 0
  }

  let fd: number
  try {
    fd = fs.openSync(pressurePath, "r+")
  } catch (error) {
    console.error(`harness: memory watcher: cannot open ${pressurePath}: ${error instanceof Error ? error.message : error}`)
    trace("watcher:exit", { reason: "pressure-open-failed" })
    return 0
  }

  const stop = (reason: string): number => {
    trace("watcher:exit", { reason, pid, shareBytes })
    try {
      fs.closeSync(fd)
    } catch {
      // Already closed.
    }
    return 0
  }

  const drain = Buffer.alloc(4096)
  let lastWarn = 0
  let siblingFds = new Map<number, number>()

  const closeSiblings = () => {
    for (const siblingFd of siblingFds.values()) {
      try {
        fs.closeSync(siblingFd)
      } catch {
        // Already closed by a racing event.
      }
    }
    siblingFds = new Map()
  }

  /**
   * Watch the supervisors of the other instances. `pidfd` becomes readable when
   * the process exits, so a survivor learns about a `kill -9` neighbour without
   * a timer and can take the freed share back immediately.
   */
  const refreshSiblings = () => {
    closeSiblings()
    if (!slicePath || !selfScope) return
    const pids = pickSiblingPids({
      selfScope,
      scopes: readSliceProcs(slicePath),
      readsSupervisor,
      selfPid: pid,
    })
    for (const sibling of pids) {
      const siblingFd = openPidfd(libc, sibling)
      if (siblingFd !== undefined) siblingFds.set(sibling, siblingFd)
    }
  }

  const rebalance = (reason: string) => {
    if (!slicePath || !Number.isFinite(poolBytes) || poolBytes <= 0) return
    try {
      const plan = rebalanceMemory({ dir: slicePath, poolBytes })
      trace("watcher:rebalance", { reason, ...plan })
    } catch (error) {
      trace("watcher:rebalance:error", {
        reason,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  refreshSiblings()

  // A PSI trigger is single-shot per fd: writing while it is still armed fails
  // with EBUSY. Arm once, disarm by reading, and re-arm only after the read.
  // Re-arming on every loop turn killed the watcher after the first sibling
  // event (measured 2026-11-11: trigger-write-failed:EBUSY).
  let armed = false
  const arm = (): boolean => {
    if (armed) return true
    try {
      fs.writeSync(fd, `${PSI_TRIGGER}\n`)
      armed = true
      return true
    } catch (error) {
      // EBUSY means someone (or an earlier turn) already armed this file. That
      // is the state we want, not a failure.
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes("EBUSY")) {
        armed = true
        return true
      }
      return false
    }
  }
  if (!arm()) return stop("trigger-arm-failed")

  for (;;) {
    if (!alive(pid)) {
      closeSiblings()
      return stop("child-gone")
    }
    if (!arm()) return stop("trigger-arm-failed")

    const fds = [fd, ...siblingFds.values()]
    const pollfd = Buffer.alloc(8 * fds.length)
    fds.forEach((value, index) => {
      pollfd.writeUInt32LE(value, index * 8)
      pollfd.writeUInt16LE(pollEventsFor(index), index * 8 + 4)
    })
    const ready = libc.symbols.poll(pollfd, fds.length, WATCH_LIFECYCLE_TIMEOUT_MS)

    // A neighbour's death is handled before PSI: the freed share must come back
    // even when this instance is nowhere near its own throttle.
    const dead: number[] = []
    for (const [sibling, siblingFd] of siblingFds) {
      const at = fds.indexOf(siblingFd)
      if (at > 0 && (pollfd.readUInt16LE(at * 8 + 6) & POLL_DEAD) !== 0) dead.push(sibling)
    }
    if (dead.length > 0) {
      trace("watcher:sibling:exit", { dead })
      for (const sibling of dead) {
        const siblingFd = siblingFds.get(sibling)
        if (siblingFd !== undefined) {
          try {
            fs.closeSync(siblingFd)
          } catch {
            // Already closed.
          }
        }
        siblingFds.delete(sibling)
      }
      rebalance("sibling-exit")
      refreshSiblings()
      continue
    }

    // Timeout: the only reason to wake up is the lifecycle check. Re-read the
    // neighbour list here too, so a newly started instance is watched even
    // though it already rebalanced everyone on its own start.
    if (ready <= 0) {
      refreshSiblings()
      continue
    }

    // Reading the file clears the trigger, so the next poll waits for the next
    // stall instead of returning immediately.
    try {
      fs.readSync(fd, drain, 0, drain.length, null)
      // Reading disarmed the trigger; the next loop turn re-arms it.
      armed = false
    } catch (error) {
      closeSiblings()
      return stop(`pressure-read-failed:${error instanceof Error ? error.message : String(error)}`)
    }

    const anon = readAnon(statPath)
    if (anon === undefined) continue
    const share = readShare(selfScope, shareBytes)
    const action = decidePressure(anon, share)
    trace("watcher:event", { pid, anon, share, spawnShare: shareBytes, action })
    if (action === "save") {
      console.error(`harness: memory watcher: anon ${anon} >= 99% of ${share}; SIGTERM ${pid} (save and restart)`)
      try {
        process.kill(pid, "SIGTERM")
      } catch {
        // The child is gone; nothing to save.
      }
      return stop("save-signalled")
    }
    if (action === "warn" && Date.now() - lastWarn >= WARN_INTERVAL_MS) {
      trace("watcher:warn", { pid, anon, share, spawnShare: shareBytes })
      lastWarn = Date.now()
      console.error(`harness: memory watcher: anon ${anon} >= 95% of ${share}; SIGUSR2 ${pid} (release caches)`)
      try {
        process.kill(pid, "SIGUSR2")
      } catch {
        return stop("warn-signal-failed")
      }
    }
  }
}
