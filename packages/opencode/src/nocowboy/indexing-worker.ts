import type { CodeIndexManager } from "@nocowboy/indexing/engine"
import { AsyncLocalStorage } from "node:async_hooks"
import { format } from "node:util"
import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs" // kilocode_change
import path from "path" // kilocode_change
import type { InitInput, Request, Result, Event, Log } from "./indexing-worker-protocol"
import { parseQdrantWarning } from "./indexing-warning"
import { cleanReindexNotice } from "./vector-store-migration"
import { runInChunks, yieldToLoop } from "./cooperative"
import { sampleRssMb } from "./session-metrics"

type Entry = {
  manager: CodeIndexManager
  progress: { dispose(): void }
  telemetry: { dispose(): void }
  db?: Database
  /** Last request time; the idle sweeper uses it to release resources. */
  lastActivity: number
  /** Enough state to rebuild the manager lazily after an idle release. */
  init: InitInput
}

const DEFAULT_IDLE_MS = 120_000
const managers = new Map<string, Entry>()
/** Init inputs of entries released in idle; a later request rehydrates them. */
const idleConfigs = new Map<string, InitInput>()
const context = new AsyncLocalStorage<string>()
const queues = new Map<string, Promise<void>>()
let idleTimer: ReturnType<typeof setInterval> | undefined
let releasing = false

function idleMs(): number {
  const value = Number(process.env.NOCOWBOY_INDEXING_IDLE_MS)
  if (Number.isFinite(value) && value >= 10) return value
  return DEFAULT_IDLE_MS
}

/** Rows across SQLite vector tables (`vectors_<model-scope>`); metadata tables are skipped. */
function countVectorRows(db: Database): number {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'vectors%'")
    .all() as Array<{ name: string }>
  let total = 0
  for (const table of tables) {
    if (table.name.endsWith("_meta")) continue
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table.name}"`).get() as { count: number } | undefined
    total += row?.count ?? 0
  }
  return total
}

function send(message: Result | Event) {
  postMessage(message)
}

function write(level: Log["level"], args: unknown[]) {
  const key = context.getStore()
  const message = format(...args)
  send({ type: "event", key, event: "log", data: { level, message } })
  if (level !== "warn") return
  const warning = parseQdrantWarning(message)
  if (warning) send({ type: "event", key, event: "warning", data: warning })
}

console.debug = (...args) => write("debug", args)
console.info = (...args) => write("info", args)
console.log = (...args) => write("info", args)
console.warn = (...args) => write("warn", args)
console.error = (...args) => write("error", args)

function shrink(entry: Entry) {
  try {
    entry.manager.cancelIndexing()
  } catch {
    // The manager may already be disposed or not initialized.
  }
  try {
    // SQLite keeps page cache and scratch memory; shrink_memory returns it to
    // the allocator without closing the database (so a later search is cheap).
    entry.db?.exec("PRAGMA shrink_memory")
  } catch {
    // Older SQLite builds or an already-closed handle: nothing to release.
  }
}

async function dispose(key: string) {
  const entry = managers.get(key)
  // A config held for a lazily released entry is dropped too: dispose means the
  // caller is done with this directory.
  idleConfigs.delete(key)
  if (!entry) return
  managers.delete(key)
  entry.progress.dispose()
  entry.telemetry.dispose()
  entry.db?.close()
  await entry.manager.dispose()
  if (managers.size === 0) stopIdleTimer()
}

async function createEntry(key: string, input: InitInput): Promise<Entry> {
  const dir = path.join(input.directory, ".nocowboy") // kilocode_change
  mkdirSync(dir, { recursive: true }) // kilocode_change
  const sqlitePath = path.join(dir, "vectors.db") // kilocode_change
  const sqliteDb = new Database(sqlitePath, { create: true }) // kilocode_change
  const notice = cleanReindexNotice({
    root: input.root,
    sqlitePath,
    sqliteVectors: countVectorRows(sqliteDb),
  })
  if (notice) console.warn(notice)
  const [engine, status] = await Promise.all([
    import("@nocowboy/indexing/engine"),
    import("@nocowboy/indexing/status"),
  ])
  const manager = new engine.CodeIndexManager(
    input.directory,
    input.root,
    input.baselineDirectory,
    sqliteDb, // kilocode_change
  )
  const progress = manager.onProgressUpdate.on(() => {
    send({ type: "event", key, event: "status", data: status.normalizeIndexingStatus(manager) })
  })
  const telemetry = manager.onTelemetry.on((data) => {
    send({ type: "event", key, event: "telemetry", data })
  })
  const entry: Entry = { manager, progress, telemetry, db: sqliteDb, lastActivity: Date.now(), init: input }
  managers.set(key, entry)
  return entry
}

async function init(request: Extract<Request, { method: "init" }>) {
  await dispose(request.key)
  idleConfigs.delete(request.key)
  const entry = await createEntry(request.key, request.input)
  const status = await import("@nocowboy/indexing/status")
  await entry.manager.initialize(request.input.config)
  entry.lastActivity = Date.now()
  ensureIdleTimer()
  send({ type: "result", id: request.id, method: "init", ok: true, value: status.normalizeIndexingStatus(entry.manager) })
}

/** Rebuild an entry released while idle, using the init input kept from before. */
async function rehydrate(key: string): Promise<Entry | undefined> {
  const input = idleConfigs.get(key)
  if (!input) return undefined
  idleConfigs.delete(key)
  const entry = await createEntry(key, input)
  const status = await import("@nocowboy/indexing/status")
  await entry.manager.initialize(input.config)
  entry.lastActivity = Date.now()
  send({ type: "event", key, event: "status", data: status.normalizeIndexingStatus(entry.manager) })
  return entry
}


function stopIdleTimer() {
  if (!idleTimer) return
  clearInterval(idleTimer)
  idleTimer = undefined
}

function ensureIdleTimer() {
  if (idleTimer) return
  const ms = idleMs()
  const idleCheckMs = Math.max(20, Math.min(30_000, Math.floor(ms / 2)))
  idleTimer = setInterval(() => {
    void releaseIdle()
  }, idleCheckMs)
  ;(idleTimer as { unref?: () => void }).unref?.()
}

async function releaseIdle() {
  // A slow disposal must not overlap the next sweep and double-dispose a manager.
  if (releasing) return
  releasing = true
  try {
    await releaseIdleEntries()
  } finally {
    releasing = false
  }
}

async function releaseIdleEntries() {
  const cutoff = Date.now() - idleMs()
  const candidates = [...managers.entries()].filter(([, entry]) => entry.lastActivity <= cutoff)
  if (candidates.length === 0) return

  for (const [key, entry] of candidates) {
    // A request for this key is in flight (long search / init) or a dispose beat
    // us to it: never tear down a manager another turn is using.
    if (queues.has(key) || managers.get(key) !== entry) continue
    managers.delete(key)
    idleConfigs.set(key, entry.init)
    entry.progress.dispose()
    entry.telemetry.dispose()
    entry.db?.close()
    await entry.manager.dispose()
    send({
      type: "event",
      key,
      event: "idle",
      data: { key, released: true, reason: "idle", idleMs: idleMs(), rssMb: sampleRssMb() },
    })
    // One disposal per turn keeps the worker responsive while it releases.
    await yieldToLoop()
  }
  // Nothing left to watch: release the sweep timer too, not just the buffers.
  if (managers.size === 0) stopIdleTimer()
}

async function handle(request: Request) {
  try {
    if (request.method === "dispose") {
      await dispose(request.key)
      send({ type: "result", id: request.id, method: "dispose", ok: true, value: undefined })
      return
    }

    if (request.method === "trim") {
      const entries = [...managers.values()]
      await runInChunks(entries, (entry) => shrink(entry), { chunkSize: 1 })
      const bun = (globalThis as { Bun?: { gc?: (force?: boolean) => void } }).Bun
      bun?.gc?.(true)
      send({ type: "result", id: request.id, method: "trim", ok: true, value: { trimmed: entries.length } })
      return
    }

    if (request.method === "search") {
      let entry = managers.get(request.key)
      if (!entry) entry = await rehydrate(request.key)
      if (entry) entry.lastActivity = Date.now()
      const value = await entry?.manager.searchIndex(request.input.query, request.input.directoryPrefix)
      send({ type: "result", id: request.id, method: "search", ok: true, value: value ?? [] })
      return
    }

    await init(request)
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    send({ type: "result", id: request.id, method: request.method, ok: false, error })
  }
}

onmessage = (event: MessageEvent<Request>) => {
  const request = event.data
  const prior = queues.get(request.key) ?? Promise.resolve()
  const task = prior.then(() => context.run(request.key, () => handle(request)))
  const queued = task.finally(() => {
    if (queues.get(request.key) === queued) queues.delete(request.key)
  })
  queues.set(request.key, queued)
}
