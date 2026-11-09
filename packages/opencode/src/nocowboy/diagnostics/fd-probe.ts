/**
 * File-descriptor probe for the TUI process.
 *
 * `new Worker()` in Bun 1.3.14 opens a descriptor triple — one eventpoll, one
 * eventfd and three timerfd — and `worker.terminate()` only releases two of the
 * timerfds. A process that creates and discards workers therefore grows a
 * permanent `eventpoll`/`eventfd`/`timerfd` triple per instance, which is what a
 * runaway file-descriptor leak looks like in `ls /proc/<pid>/fd`.
 *
 * The probe answers three questions with evidence instead of theory:
 *   1. what does the descriptor table look like right now, by type;
 *   2. how much did it change between two points in the session;
 *   3. who created a worker — the creation stack, captured at the call site.
 *
 * It is inert unless `NOCOWBOY_FD_PROBE=1`: when the variable is unset the
 * module records that fact once at import, patches nothing and every entry
 * point returns without touching `/proc`. There are no timers — sampling
 * happens only on an explicit `mark()` call.
 *
 * Both worker constructors are instrumented. `globalThis.Worker` covers call
 * sites that write `new Worker(...)`; `node:worker_threads` covers libraries
 * that import the builtin directly (`@opentui/core` falls back to it on
 * runtimes without a global worker). A library that captured either
 * constructor *before* this module was evaluated cannot be seen, so this file
 * must be the first import of every process entry point.
 *
 * Output goes through `Log` only. Writing to stdout would corrupt the TUI frame.
 */
import { readdirSync, readlinkSync } from "node:fs"
import * as Log from "@nocowboy/core/util/log"

export type FdKind = "eventpoll" | "eventfd" | "timerfd" | "socket" | "pipe" | "file" | "other"

/** Stable key order, so two histograms can be diffed and compared literally. */
export const FD_KINDS: readonly FdKind[] = ["eventpoll", "eventfd", "timerfd", "socket", "pipe", "file", "other"]

export type FdHistogram = Record<FdKind, number>

export type WorkerCounters = {
  /** Worker instances constructed through an instrumented constructor. */
  created: number
  /** Constructed and not terminated yet. */
  alive: number
  /** `terminate()` called on them. */
  terminated: number
}

export type WorkerCreation = {
  id: number
  /** `web` for `globalThis.Worker`, `thread` for `node:worker_threads`. */
  kind: "web" | "thread"
  script: string
  at: number
  stack: string
}

export type FdSnapshot = {
  label: string
  at: number
  pid: number
  total: number
  histogram: FdHistogram
  workers: WorkerCounters
}

/** One check at import time; the whole module is a no-op when this is false. */
export const enabled = process.env.NOCOWBOY_FD_PROBE === "1"

const log = Log.create({ service: "fd-probe" })
const FD_DIR = "/proc/self/fd"
/** Enough history to see a burst without pinning a whole session in memory. */
const MAX_CREATIONS = 64

const counters: WorkerCounters = { created: 0, alive: 0, terminated: 0 }
const terminatedWorkers = new WeakSet<object>()
const creations: WorkerCreation[] = []
let installed = 0
let last: FdSnapshot | undefined

/** Map one `readlink(/proc/self/fd/N)` target onto a descriptor kind. */
export function classifyFdTarget(target: string): FdKind {
  if (target.startsWith("anon_inode:")) {
    const inner = target.slice("anon_inode:".length)
    const open = inner.indexOf("[")
    const close = inner.indexOf("]")
    const name = open >= 0 && close > open ? inner.slice(open + 1, close) : ""
    if (name === "eventpoll" || name === "eventfd" || name === "timerfd") return name
    return "other"
  }
  if (target.startsWith("socket:")) return "socket"
  if (target.startsWith("pipe:")) return "pipe"
  if (target.startsWith("/")) return "file"
  return "other"
}

export function emptyHistogram(): FdHistogram {
  return { eventpoll: 0, eventfd: 0, timerfd: 0, socket: 0, pipe: 0, file: 0, other: 0 }
}

export function histogramFromTargets(targets: Iterable<string>): FdHistogram {
  const histogram = emptyHistogram()
  for (const target of targets) histogram[classifyFdTarget(target)] += 1
  return histogram
}

/** Per-kind difference `after - before`; kinds that did not move are omitted. */
export function diffHistograms(before: FdHistogram, after: FdHistogram): Partial<FdHistogram> {
  const delta: Partial<FdHistogram> = {}
  for (const kind of FD_KINDS) {
    const value = after[kind] - before[kind]
    if (value !== 0) delta[kind] = value
  }
  return delta
}

/** Readable descriptor link targets, or `undefined` where /proc is unavailable. */
export function readFdTargets(dir = FD_DIR): string[] | undefined {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return undefined
  }
  const targets: string[] = []
  for (const name of names) {
    try {
      targets.push(readlinkSync(`${dir}/${name}`))
    } catch {
      // A descriptor can close between readdir and readlink; skip it.
    }
  }
  return targets
}

/** Current descriptor histogram. Returns `undefined` when the probe is off. */
export function fdHistogram(dir = FD_DIR): FdHistogram | undefined {
  if (!enabled) return undefined
  const targets = readFdTargets(dir)
  return targets ? histogramFromTargets(targets) : undefined
}

/** Full snapshot with counters. Returns `undefined` when the probe is off. */
export function fdScreen(label = "screen"): FdSnapshot | undefined {
  if (!enabled) return undefined
  return capture(label)
}

/**
 * Sampling point. Logs the delta since the previous mark (and always the
 * snapshot at `debug`), so a growing boundary is one line of evidence.
 */
export function mark(label: string): FdSnapshot | undefined {
  if (!enabled) return undefined
  const snapshot = capture(label)
  if (!snapshot) return undefined

  const delta = last ? diffHistograms(last.histogram, snapshot.histogram) : {}
  const deltaTotal = last ? snapshot.total - last.total : snapshot.total
  if (!last || deltaTotal !== 0) {
    log.info("fd mark", {
      label,
      since: last?.label,
      total: snapshot.total,
      delta_total: deltaTotal,
      delta,
      workers: snapshot.workers,
    })
  } else {
    log.debug("fd mark", { label, since: last?.label, total: snapshot.total, workers: snapshot.workers })
  }
  last = snapshot
  return snapshot
}

/** Forget the previous mark, so the next one reports an absolute snapshot. */
export function resetMarks(): void {
  last = undefined
}

/** Worker instances created through an instrumented constructor. */
export function wrappedWorkerCount(): number {
  return counters.created
}

export function workerCounters(): WorkerCounters {
  return { ...counters }
}

/** Recent worker creations, newest last. Oldest entries are dropped. */
export function workerCreations(): WorkerCreation[] {
  return creations.map((item) => ({ ...item }))
}

/**
 * Patch the two worker constructors with recorders that log the creation stack
 * and track live/terminated instances. Idempotent; returns how many
 * constructors were patched by this call.
 */
export function instrumentWorker(): number {
  if (installed) return 0
  let patchCount = 0
  if (typeof globalThis.Worker === "function") {
    try {
      globalThis.Worker = wrap("web", globalThis.Worker) as typeof Worker
      patchCount += 1
    } catch (err) {
      log.warn("fd probe could not wrap the web Worker", { error: String(err) })
    }
  }
  const threads = builtinWorkerThreads()
  if (threads && typeof threads.Worker === "function") {
    try {
      threads.Worker = wrap("thread", threads.Worker as WorkerCtor)
      patchCount += 1
    } catch (err) {
      log.warn("fd probe could not wrap node:worker_threads", { error: String(err) })
    }
  }
  if (patchCount === 0) return 0
  installed = patchCount
  log.info("fd probe installed", { pid: process.pid, constructors: patchCount })
  return patchCount
}

type WorkerCtor = new (script: any, options?: any) => Worker
type WorkerThreadsModule = { Worker?: WorkerCtor }

function builtinWorkerThreads(): WorkerThreadsModule | undefined {
  const loader = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
  if (typeof loader !== "function") return undefined
  try {
    return loader.call(process, "node:worker_threads") as WorkerThreadsModule | undefined
  } catch {
    return undefined
  }
}

function wrap(kind: "web" | "thread", Original: WorkerCtor): WorkerCtor {
  const Wrapped = function (this: unknown, script: unknown, options?: unknown): Worker {
    const worker = new Original(script, options)
    const id = ++counters.created
    counters.alive += 1
    const stack = new Error("worker created").stack ?? ""
    record({ id, kind, script: describeScript(script), at: Date.now(), stack })

    const terminate = worker.terminate.bind(worker)
    worker.terminate = () => {
      if (!terminatedWorkers.has(worker)) {
        terminatedWorkers.add(worker)
        counters.alive -= 1
        counters.terminated += 1
        log.info("worker terminated", { id, kind, alive: counters.alive, terminated: counters.terminated, stack })
      }
      return terminate()
    }
    return worker
  } as unknown as WorkerCtor

  Wrapped.prototype = Original.prototype
  for (const key of Reflect.ownKeys(Original)) {
    if (key === "prototype" || key === "length" || key === "name") continue
    try {
      const descriptor = Object.getOwnPropertyDescriptor(Original, key)
      if (descriptor) Object.defineProperty(Wrapped, key, descriptor)
    } catch {
      // A non-configurable static is not copyable; construction still works.
    }
  }
  return Wrapped
}

function record(creation: WorkerCreation): void {
  creations.push(creation)
  if (creations.length > MAX_CREATIONS) creations.shift()
  log.info("worker created", {
    id: creation.id,
    kind: creation.kind,
    alive: counters.alive,
    script: creation.script,
    stack: creation.stack,
  })
}

function capture(label: string): FdSnapshot | undefined {
  const targets = readFdTargets()
  if (!targets) return undefined
  return {
    label,
    at: Date.now(),
    pid: process.pid,
    total: targets.length,
    histogram: histogramFromTargets(targets),
    workers: workerCounters(),
  }
}

function describeScript(script: unknown): string {
  if (typeof script === "string") {
    // `node:worker_threads` with `eval: true` hands over the whole bootstrap
    // source; a fingerprint is enough to identify the call site.
    return script.length > 120 ? `${script.slice(0, 117)}...` : script
  }
  if (script instanceof URL) return script.href
  return String(script)
}

if (enabled) {
  instrumentWorker()
  log.info("fd probe enabled", { pid: process.pid, role: process.env.KILO_PROCESS_ROLE ?? "unknown" })
}
