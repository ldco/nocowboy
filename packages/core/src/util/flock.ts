import path from "path"
import os from "os"
import { readFileSync, statSync } from "fs"
import { randomBytes, randomUUID } from "crypto"
import { mkdir, readFile, rm, stat, utimes, writeFile } from "fs/promises"
import { Hash } from "./hash"
import { Effect } from "effect"

export type FlockGlobal = {
  state: string
}

export namespace Flock {
  let global: FlockGlobal | undefined

  export function setGlobal(g: FlockGlobal) {
    global = g
  }

  const root = () => {
    if (!global) throw new Error("Flock global not set")
    return path.join(global.state, "locks")
  }

  // Defaults for callers that do not provide timing options.
  // A lock on a small state file is held for milliseconds; a waiter that is
  // still blocked after this long needs the holder's name, not another four
  // minutes of silence. Callers that legitimately wait for a long job (a repo
  // clone) pass `timeoutMs` explicitly.
  const defaultOpts = {
    staleMs: 60_000,
    timeoutMs: 15_000,
    baseDelayMs: 100,
    maxDelayMs: 2_000,
  }

  export interface WaitEvent {
    key: string
    attempt: number
    delay: number
    waited: number
  }

  export type Wait = (input: WaitEvent) => void | Promise<void>

  export interface Options {
    dir?: string
    signal?: AbortSignal
    staleMs?: number
    timeoutMs?: number
    baseDelayMs?: number
    maxDelayMs?: number
    /** Heartbeat cadence; defaults to a third of `staleMs`. */
    heartbeatMs?: number
    onWait?: Wait
  }

  /** The lock directory for a key (also useful to inspect it without waiting). */
  export function lockPath(key: string, dir?: string) {
    return path.join(dir ?? root(), Hash.fast(key) + ".lock")
  }

  type Opts = {
    staleMs: number
    timeoutMs: number
    baseDelayMs: number
    maxDelayMs: number
  }

  type Owned = {
    acquired: true
    startHeartbeat: (intervalMs?: number) => void
    release: () => Promise<void>
  }

  export interface Lease {
    release: () => Promise<void>
    [Symbol.asyncDispose]: () => Promise<void>
  }

  /**
   * Boot id of this machine, when the platform exposes one. Combined with the
   * pid it distinguishes a crashed owner from a live one across reboots: a
   * recycled pid in a new boot is not the owner that wrote the metadata.
   */
  function bootId() {
    try {
      return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
    } catch {
      return ""
    }
  }

  /** True when the metadata names a process that cannot still be running. */
  function ownerDead(meta: unknown): boolean {
    if (typeof meta !== "object" || meta === null) return false
    const row = meta as { pid?: unknown; hostname?: unknown; bootId?: unknown }
    if (typeof row.pid !== "number" || row.pid <= 0) return false
    if (typeof row.hostname !== "string" || row.hostname !== os.hostname()) return false
    const current = bootId()
    if (typeof row.bootId === "string" && row.bootId.length > 0 && current.length > 0 && row.bootId !== current) {
      return true
    }
    try {
      process.kill(row.pid, 0)
      return false
    } catch (err) {
      // EPERM means the process exists but belongs to someone else.
      return code(err) !== "EPERM"
    }
  }

  async function ownerMetadata(metaPath: string) {
    const raw = await readFile(metaPath, "utf8").catch(() => undefined)
    if (!raw) return undefined
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return undefined
    }
  }

  function code(err: unknown) {
    if (typeof err !== "object" || err === null || !("code" in err)) return
    const value = err.code
    if (typeof value !== "string") return
    return value
  }

  function sleep(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new Error("Aborted"))
        return
      }

      let timer: NodeJS.Timeout | undefined

      const done = () => {
        signal?.removeEventListener("abort", abort)
        resolve()
      }

      const abort = () => {
        if (timer) {
          clearTimeout(timer)
        }
        signal?.removeEventListener("abort", abort)
        reject(signal?.reason ?? new Error("Aborted"))
      }

      signal?.addEventListener("abort", abort, { once: true })
      timer = setTimeout(done, ms)
    })
  }

  function jitter(ms: number) {
    const j = Math.floor(ms * 0.3)
    const d = Math.floor(Math.random() * (2 * j + 1)) - j
    return Math.max(0, ms + d)
  }

  function mono() {
    return performance.now()
  }

  function wall() {
    return performance.timeOrigin + mono()
  }

  async function stats(file: string) {
    try {
      return await stat(file)
    } catch (err) {
      const errCode = code(err)
      if (errCode === "ENOENT" || errCode === "ENOTDIR") return
      throw err
    }
  }

  async function stale(lockDir: string, heartbeatPath: string, metaPath: string, staleMs: number) {
    // Stale detection allows automatic recovery after crashed owners. A pid
    // and boot id in the metadata make a crash detectable immediately instead
    // of waiting for the full stale window: a SIGKILLed owner stops bumping
    // the heartbeat, but its process is gone right away.
    const ownerMeta = await ownerMetadata(metaPath)
    if (ownerDead(ownerMeta)) return true

    const now = wall()
    const heartbeat = await stats(heartbeatPath)
    if (heartbeat) {
      return now - heartbeat.mtimeMs > staleMs
    }

    const meta = await stats(metaPath)
    if (meta) {
      return now - meta.mtimeMs > staleMs
    }

    const dir = await stats(lockDir)
    if (!dir) {
      return false
    }

    return now - dir.mtimeMs > staleMs
  }

  async function tryAcquireLockDir(lockDir: string, opts: Opts): Promise<Owned | { acquired: false }> {
    const token = randomUUID?.() ?? randomBytes(16).toString("hex")
    const metaPath = path.join(lockDir, "meta.json")
    const heartbeatPath = path.join(lockDir, "heartbeat")

    try {
      await mkdir(lockDir, { mode: 0o700 })
    } catch (err) {
      if (code(err) !== "EEXIST") {
        throw err
      }

      if (!(await stale(lockDir, heartbeatPath, metaPath, opts.staleMs))) {
        return { acquired: false }
      }

      const breakerPath = lockDir + ".breaker"
      try {
        await mkdir(breakerPath, { mode: 0o700 })
      } catch (claimErr) {
        const errCode = code(claimErr)
        if (errCode === "EEXIST") {
          const breaker = await stats(breakerPath)
          if (breaker && wall() - breaker.mtimeMs > opts.staleMs) {
            await rm(breakerPath, { recursive: true, force: true }).catch(() => undefined)
          }
          return { acquired: false }
        }

        if (["ENOENT", "ENOTDIR"].includes(String(errCode))) {
          return { acquired: false }
        }

        throw claimErr
      }

      try {
        // Breaker ownership ensures only one contender performs stale cleanup.
        if (!(await stale(lockDir, heartbeatPath, metaPath, opts.staleMs))) {
          return { acquired: false }
        }

        await rm(lockDir, { recursive: true, force: true })

        try {
          await mkdir(lockDir, { mode: 0o700 })
        } catch (retryErr) {
          const errCode = code(retryErr)
          if (["EEXIST", "ENOTEMPTY"].includes(String(errCode))) {
            return { acquired: false }
          }
          throw retryErr
        }
      } finally {
        await rm(breakerPath, { recursive: true, force: true }).catch(() => undefined)
      }
    }

    const meta = {
      token,
      pid: process.pid,
      hostname: os.hostname(),
      bootId: bootId(),
      createdAt: new Date().toISOString(),
    }

    await writeFile(heartbeatPath, "", { flag: "wx" }).catch(async () => {
      await rm(lockDir, { recursive: true, force: true })
      throw new Error("Lock acquired but heartbeat already existed (possible compromise).")
    })

    await writeFile(metaPath, JSON.stringify(meta, null, 2), { flag: "wx" }).catch(async () => {
      await rm(lockDir, { recursive: true, force: true })
      throw new Error("Lock acquired but meta.json already existed (possible compromise).")
    })

    let timer: NodeJS.Timeout | undefined

    const startHeartbeat = (intervalMs = Math.max(100, Math.floor(opts.staleMs / 3))) => {
      if (timer) return
      // Heartbeat prevents long critical sections from being evicted as stale.
      timer = setInterval(() => {
        const t = new Date()
        void utimes(heartbeatPath, t, t).catch(() => undefined)
      }, intervalMs)
      timer.unref?.()
    }

    const release = async () => {
      if (timer) {
        clearInterval(timer)
        timer = undefined
      }

      const current = await readFile(metaPath, "utf8")
        .then((raw) => {
          const parsed = JSON.parse(raw)
          if (!parsed || typeof parsed !== "object") return {}
          return {
            token: "token" in parsed && typeof parsed.token === "string" ? parsed.token : undefined,
          }
        })
        .catch((err) => {
          const errCode = code(err)
          if (errCode === "ENOENT" || errCode === "ENOTDIR") {
            throw new Error("Refusing to release: lock is compromised (metadata missing).")
          }
          if (err instanceof SyntaxError) {
            throw new Error("Refusing to release: lock is compromised (metadata invalid).")
          }
          throw err
        })
      // Token check prevents deleting a lock that was re-acquired by another process.
      if (current.token !== token) {
        throw new Error("Refusing to release: lock token mismatch (not the owner).")
      }

      await rm(lockDir, { recursive: true, force: true })
    }

    return {
      acquired: true,
      startHeartbeat,
      release,
    }
  }

  async function acquireLockDir(
    lockDir: string,
    input: { key: string; onWait?: Wait; signal?: AbortSignal },
    opts: Opts,
  ) {
    const stop = mono() + opts.timeoutMs
    let attempt = 0
    let waited = 0
    let delay = opts.baseDelayMs

    while (true) {
      input.signal?.throwIfAborted()

      const res = await tryAcquireLockDir(lockDir, opts)
      if (res.acquired) {
        return res
      }

      if (mono() > stop) {
        throw new Error(`Timed out waiting for lock: ${input.key}`)
      }

      attempt += 1
      const ms = jitter(delay)
      await input.onWait?.({
        key: input.key,
        attempt,
        delay: ms,
        waited,
      })
      await sleep(ms, input.signal)
      waited += ms
      delay = Math.min(opts.maxDelayMs, Math.floor(delay * 1.7))
    }
  }

  export async function acquire(key: string, input: Options = {}): Promise<Lease> {
    input.signal?.throwIfAborted()
    const cfg: Opts = {
      staleMs: input.staleMs ?? defaultOpts.staleMs,
      timeoutMs: input.timeoutMs ?? defaultOpts.timeoutMs,
      baseDelayMs: input.baseDelayMs ?? defaultOpts.baseDelayMs,
      maxDelayMs: input.maxDelayMs ?? defaultOpts.maxDelayMs,
    }
    const dir = input.dir ?? root()

    await mkdir(dir, { recursive: true })
    const lockfile = lockPath(key, dir)
    const lock = await acquireLockDir(
      lockfile,
      {
        key,
        onWait: input.onWait,
        signal: input.signal,
      },
      cfg,
    )
    lock.startHeartbeat(input.heartbeatMs)

    const release = () => lock.release()
    return {
      release,
      [Symbol.asyncDispose]() {
        return release()
      },
    }
  }

  /**
   * One non-blocking acquisition attempt. A second process gets `undefined`
   * immediately instead of waiting out a timeout — that is the distinction a
   * workspace lease needs: "someone else owns the trunk" is an answer, not a
   * wait.
   */
  export async function tryAcquire(key: string, input: Options = {}): Promise<Lease | undefined> {
    input.signal?.throwIfAborted()
    const cfg: Opts = {
      staleMs: input.staleMs ?? defaultOpts.staleMs,
      timeoutMs: input.timeoutMs ?? defaultOpts.timeoutMs,
      baseDelayMs: input.baseDelayMs ?? defaultOpts.baseDelayMs,
      maxDelayMs: input.maxDelayMs ?? defaultOpts.maxDelayMs,
    }
    const dir = input.dir ?? root()
    await mkdir(dir, { recursive: true })
    const lock = await tryAcquireLockDir(lockPath(key, dir), cfg)
    if (!lock.acquired) return undefined
    lock.startHeartbeat(input.heartbeatMs)
    const release = () => lock.release()
    return {
      release,
      [Symbol.asyncDispose]() {
        return release()
      },
    }
  }

  export interface Inspection {
    /** A live owner holds the lock right now. */
    held: boolean
    /** The directory exists but its owner is dead or its heartbeat expired. */
    stale: boolean
    path: string
  }

  /**
   * Synchronous read-only view of a lock for UI and error messages. It never
   * claims or clears anything: the authority stays the lock directory and the
   * atomic acquisition in `tryAcquire`.
   */
  export function inspectSync(key: string, input: { dir?: string; staleMs?: number } = {}): Inspection {
    const lockDir = lockPath(key, input.dir)
    const staleMs = input.staleMs ?? defaultOpts.staleMs
    const now = Date.now()
    try {
      const metaRaw = readFileSync(path.join(lockDir, "meta.json"), "utf8")
      try {
        if (ownerDead(JSON.parse(metaRaw) as unknown)) return { held: false, stale: true, path: lockDir }
      } catch {
        // Unreadable metadata is not authoritative; the heartbeat below still is.
      }
    } catch {
      // No metadata yet: fresh acquisition writes it right after the lock dir.
    }
    const age = (file: string) => {
      try {
        return now - statSync(file).mtimeMs
      } catch {
        return undefined
      }
    }
    const heartbeat = age(path.join(lockDir, "heartbeat"))
    if (heartbeat !== undefined) return { held: heartbeat <= staleMs, stale: heartbeat > staleMs, path: lockDir }
    const meta = age(path.join(lockDir, "meta.json"))
    if (meta !== undefined) return { held: meta <= staleMs, stale: meta > staleMs, path: lockDir }
    const dir = age(lockDir)
    if (dir === undefined) return { held: false, stale: false, path: lockDir }
    return { held: dir <= staleMs, stale: dir > staleMs, path: lockDir }
  }

  export async function withLock<T>(key: string, fn: () => Promise<T>, input: Options = {}) {
    await using _ = await acquire(key, input)
    input.signal?.throwIfAborted()
    return await fn()
  }

  export const effect = Effect.fn("Flock.effect")(function* (key: string, input: Options = {}) {
    return yield* Effect.acquireRelease(
      Effect.promise((signal) => Flock.acquire(key, { ...input, signal })).pipe(
        Effect.withSpan("Flock.acquire", {
          attributes: { key },
        }),
      ),
      (lock) => Effect.promise(() => lock.release()).pipe(Effect.withSpan("Flock.release")),
    ).pipe(Effect.asVoid)
  })
}
