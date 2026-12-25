export * as Log from "./log"

import path from "path"
import { existsSync, writeFileSync } from "fs" // kilocode_change
import fs from "fs/promises"
import * as Global from "../global"
import { Schema } from "effect"
import { Glob } from "./glob"
import { createStream } from "rotating-file-stream" // kilocode_change
import { KILO_RUN_ID } from "./opencode-process" // kilocode_change

export const Level = Schema.Literals(["DEBUG", "INFO", "WARN", "ERROR"]).annotate({
  identifier: "LogLevel",
  description: "Log level",
})
export type Level = Schema.Schema.Type<typeof Level>

const levelPriority: Record<Level, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
}
const keep = 10
const initializedRunID = "KILO_LOG_INITIALIZED_RUN_ID"

let level: Level = "INFO"

function shouldLog(input: Level): boolean {
  return levelPriority[input] >= levelPriority[level]
}

export type Logger = {
  debug(message?: any, extra?: Record<string, any>): void
  info(message?: any, extra?: Record<string, any>): void
  error(message?: any, extra?: Record<string, any>): void
  warn(message?: any, extra?: Record<string, any>): void
  tag(key: string, value: string): Logger
  clone(): Logger
  time(
    message: string,
    extra?: Record<string, any>,
  ): {
    stop(): void
    [Symbol.dispose](): void
  }
}

const loggers = new Map<string, Logger>()

export const Default = create({ service: "default" })

export interface Options {
  print: boolean
  dev?: boolean
  level?: Level
}

let logpath = ""
export function file() {
  return logpath
}
const stderr = (msg: any) => {
  process.stderr.write(msg)
  return msg.length
}
let write = stderr
let stream: ReturnType<typeof createStream> | undefined // kilocode_change
let pendingWrites = 0 // kilocode_change
let flushWaiters: Array<() => void> = [] // kilocode_change

// kilocode_change start - serialize concurrent inits
// Preload and test files (or startup paths) call init without awaiting it.
// Interleaved awaits used to leave logpath and write pointing at different
// sinks (and leak the overwritten stream), so later lines disappeared from
// the file reported by file().
let initQueue: Promise<void> = Promise.resolve()
export function init(options: Options): Promise<void> {
  const next = initQueue.then(() => initNow(options))
  initQueue = next.catch(() => {})
  return next
}

async function initNow(options: Options) {
  // kilocode_change end
  if (options.level) level = options.level
  void cleanup(Global.Path.log)
  // kilocode_change start - initialize one rotating stream and truncate dev.log once per Kilo run
  if (stream) {
    const active = stream
    stream = undefined
    await new Promise<void>((resolve) => active.end(resolve))
  }
  if (options.print) {
    write = stderr
    return
  }
  logpath = path.join(
    Global.Path.log,
    options.dev ? "dev.log" : new Date().toISOString().split(".")[0].replace(/:/g, "") + ".log",
  )
  const run = process.env[KILO_RUN_ID]
  if (!options.dev || !run || process.env[initializedRunID] !== run) {
    await fs.truncate(logpath).catch(() => {})
    if (options.dev && run) process.env[initializedRunID] = run
  }
  const dir = path.dirname(logpath)
  const active = createStream(path.basename(logpath), {
    size: "50M",
    maxFiles: 10,
    history: ".log-history",
    path: dir,
  })
  stream = active
  active.on("rotation", () => {
    if (!existsSync(dir)) return

    try {
      // RATIONALE: If current log path was deleted while stream still holds the fd,
      // rotating-file-stream will try to rename a missing path and emit ENOENT.
      writeFileSync(logpath, "", { flag: "wx" })
    } catch (err) {
      if (typeof err === "object" && err && "code" in err && err.code === "EEXIST") return

      const msg = err instanceof Error ? err.message : String(err)
      process.stderr.write("log stream warning: " + msg + "\n")
    }
  })
  active.on("error", (err: Error) => {
    process.stderr.write("log stream error: " + err.message + "\n")
  })
  active.on("warning", (err: Error) => {
    process.stderr.write("log stream warning: " + err.message + "\n")
  })
  write = (msg: any) => {
    pendingWrites++
    active.write(msg, () => {
      pendingWrites--
      if (pendingWrites === 0) {
        for (const resolve of flushWaiters.splice(0)) resolve()
      }
    })
    return msg.length
  }
  // kilocode_change end
}

/**
 * A sink that can finish its pending writes and report back.
 *
 * `rotating-file-stream` buffers, so a line written immediately before
 * `process.exit()` can be lost — that is how the TUI's own "shutting down tui
 * thread" reason disappeared from the log on 2026-11-12, leaving a dead session
 * with no recorded cause.
 */
export type Drainable = { end(callback: () => void): unknown }

/**
 * Wait for `target` to flush, bounded by `timeoutMs`.
 *
 * Never rejects: a sink that errors or never calls back is treated as done once
 * the timeout elapses, because shutdown must not hang on the logger.
 */
export async function drainStream(target: Drainable | undefined, timeoutMs: number): Promise<void> {
  if (!target) return
  await Promise.race([
    new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolve()
      }
      try {
        target.end(done)
      } catch {
        done()
      }
    }),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs)
      timer.unref?.()
    }),
  ])
}

/**
 * Wait until every log line accepted by the file sink has been written,
 * bounded by `timeoutMs`. Never rejects: diagnosis must not hang the caller.
 */
export async function flush(timeoutMs = 1000): Promise<void> { // kilocode_change
  if (pendingWrites === 0) return
  await new Promise<void>((resolve) => {
    let settled = false
    const timer = setTimeout(done, timeoutMs)
    timer.unref?.()
    function done() {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const index = flushWaiters.indexOf(done)
      if (index >= 0) flushWaiters.splice(index, 1)
      resolve()
    }
    flushWaiters.push(done)
  })
}

/**
 * Stop the file sink and wait for what it already accepted to hit the disk.
 *
 * Call this exactly once, immediately before an explicit exit. Later log lines
 * go to stderr, so a shutdown that changes its mind does not write into a
 * closed stream.
 */
export async function drain(timeoutMs = 1000): Promise<void> {
  const active = stream
  if (!active) return
  stream = undefined
  write = stderr
  await drainStream(active, timeoutMs)
}

async function cleanup(dir: string) {
  const files = (
    await Glob.scan("????-??-??T??????.log", {
      cwd: dir,
      absolute: false,
      include: "file",
    }).catch(() => [])
  )
    .filter((file) => path.basename(file) === file)
    .sort()
  if (files.length <= keep) return

  const doomed = files.slice(0, -keep)
  await Promise.all(doomed.map((file) => fs.unlink(path.join(dir, file)).catch(() => {})))
}

function formatError(error: Error, depth = 0): string {
  const result = error.message
  return error.cause instanceof Error && depth < 10
    ? result + " Caused by: " + formatError(error.cause, depth + 1)
    : result
}

let last = Date.now()
export function create(tags?: Record<string, any>) {
  tags = tags || {}
  const service = tags["service"]
  if (service && typeof service === "string") {
    const cached = loggers.get(service)
    if (cached) {
      return cached
    }
  }
  function build(message: any, extra?: Record<string, any>) {
    const prefix = Object.entries({
      ...tags,
      ...extra,
    })
      .filter(([_, value]) => value !== undefined && value !== null)
      .map(([key, value]) => {
        const prefix = `${key}=`
        if (value instanceof Error) return prefix + formatError(value)
        if (typeof value === "object") return prefix + JSON.stringify(value)
        return prefix + value
      })
      .join(" ")
    const next = new Date()
    const diff = next.getTime() - last
    last = next.getTime()
    return [next.toISOString().split(".")[0], "+" + diff + "ms", prefix, message].filter(Boolean).join(" ") + "\n"
  }
  const result: Logger = {
    debug(message?: any, extra?: Record<string, any>) {
      if (shouldLog("DEBUG")) {
        write("DEBUG " + build(message, extra))
      }
    },
    info(message?: any, extra?: Record<string, any>) {
      if (shouldLog("INFO")) {
        write("INFO  " + build(message, extra))
      }
    },
    error(message?: any, extra?: Record<string, any>) {
      if (shouldLog("ERROR")) {
        write("ERROR " + build(message, extra))
      }
    },
    warn(message?: any, extra?: Record<string, any>) {
      if (shouldLog("WARN")) {
        write("WARN  " + build(message, extra))
      }
    },
    tag(key: string, value: string) {
      if (tags) tags[key] = value
      return result
    },
    clone() {
      return create({ ...tags })
    },
    time(message: string, extra?: Record<string, any>) {
      const now = Date.now()
      result.info(message, { status: "started", ...extra })
      function stop() {
        result.info(message, {
          status: "completed",
          duration: Date.now() - now,
          ...extra,
        })
      }
      return {
        stop,
        [Symbol.dispose]() {
          stop()
        },
      }
    },
  }
  if (service && typeof service === "string") {
    loggers.set(service, result)
  }
  return result
}
