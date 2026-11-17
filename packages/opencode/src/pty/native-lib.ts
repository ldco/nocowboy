/**
 * `bun-pty` loads its Rust pty library with `dlopen`, and it resolves the path
 * through `require("../rust-pty/target/release/librust_pty.so")`. In a compiled
 * Bun binary that `require` is rewritten to a virtual path inside the
 * executable's virtual filesystem:
 *
 *   x.exports = "/$bunfs/root/librust_pty-6h2x94h6.so"
 *
 * `Bun.file()` can read that path, `dlopen` cannot (`ERR_DLOPEN_FAILED`), so
 * every shipped binary started with `lib === undefined` and logged
 * `Failed to load lib`. The bytes are still part of the executable
 * (`Bun.embeddedFiles`), so this module materialises them into a real file and
 * points `bun-pty` at it through `BUN_PTY_LIB` — the env variable its resolver
 * honours before it ever touches the bunfs path.
 */
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"

/** A `Bun.embeddedFiles` entry: a blob that also carries the file's name. */
export type EmbeddedFile = {
  readonly name: string
  arrayBuffer(): Promise<ArrayBuffer>
}

/**
 * Candidate file names for the current platform, in bun-pty's own priority
 * order. Kept in step with `bun-pty/src/terminal.ts`.
 */
export function ptyLibNames(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string[] {
  if (platform === "win32") return ["rust_pty.dll"]
  if (platform === "darwin") {
    return arch === "arm64" ? ["librust_pty_arm64.dylib", "librust_pty.dylib"] : ["librust_pty.dylib"]
  }
  return arch === "arm64" ? ["librust_pty_arm64.so", "librust_pty.so"] : ["librust_pty.so"]
}

/**
 * The embedded file name carries a bundler hash (`librust_pty-6h2x94h6.so`)
 * while the library name does not. Strip only the directory and the hash so an
 * embedded entry can be matched against `ptyLibNames`.
 */
export function embeddedBaseName(name: string): string {
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"))
  return name.slice(slash + 1).replace(/-[a-z0-9]{6,}(\.[a-z0-9]+)$/i, "$1")
}

/** The embedded entry that matches the first candidate for this platform. */
export function pickEmbedded(names: readonly string[], wanted: readonly string[]): string | undefined {
  const byBase = new Map<string, string>()
  for (const name of names) byBase.set(embeddedBaseName(name), name)
  for (const want of wanted) {
    const hit = byBase.get(want)
    if (hit) return hit
  }
  return undefined
}

export type PreparePtyLibOptions = {
  platform?: NodeJS.Platform
  arch?: string
  /** Defaults to `process.env`; the resolved path is written here. */
  env?: Record<string, string | undefined>
  /** Defaults to `Bun.embeddedFiles` (empty outside a compiled binary). */
  embedded?: readonly EmbeddedFile[]
  /** Directory the library is written to. Defaults to `<cache>/native`. */
  dir?: string
}

function embeddedFiles(): readonly EmbeddedFile[] {
  if (typeof Bun === "undefined") return []
  return (Bun as unknown as { embeddedFiles?: EmbeddedFile[] }).embeddedFiles ?? []
}

async function cacheDir() {
  const { Global } = await import("@nocowboy/core/global")
  return path.join(Global.Path.cache, "native")
}

/** Content-addressed name so a rebuilt binary never reuses another build's lib. */
function cacheName(name: string, bytes: Uint8Array): string {
  const base = embeddedBaseName(name)
  const ext = path.extname(base)
  const stem = base.slice(0, base.length - ext.length)
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16)
  return `${stem}-${hash}${ext}`
}

function sizeOf(file: string): number | undefined {
  return fs.statSync(file, { throwIfNoEntry: false })?.size
}

function writeAtomic(dest: string, bytes: Uint8Array) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const staged = `${dest}.new-${process.pid}`
  try {
    fs.writeFileSync(staged, bytes, { mode: 0o755 })
    fs.renameSync(staged, dest)
  } catch (error) {
    fs.rmSync(staged, { force: true })
    // Two windows of the same build can materialise the library concurrently.
    // Accept a complete copy written by the other process; anything else is a
    // real failure (full disk, read-only cache) and must surface.
    if (sizeOf(dest) !== bytes.byteLength) throw error
  }
  // writeFileSync's mode is masked by umask; dlopen needs the file readable.
  try {
    fs.chmodSync(dest, 0o755)
  } catch {
    /* win32 has no POSIX mode bits */
  }
}

/**
 * Make the bun-pty native library loadable by `dlopen` and record its path in
 * `BUN_PTY_LIB`. Returns the path, or `undefined` when nothing had to be done
 * (development run, a valid `BUN_PTY_LIB` already set, or no embedded library).
 *
 * Must run before `bun-pty` is evaluated: its resolver reads the environment at
 * module scope.
 */
export async function preparePtyLib(opts: PreparePtyLibOptions = {}): Promise<string | undefined> {
  const env = opts.env ?? process.env
  const current = env["BUN_PTY_LIB"]

  const embedded = opts.embedded ?? embeddedFiles()
  if (embedded.length === 0) return current && fs.existsSync(current) ? current : undefined
  const hit = pickEmbedded(
    embedded.map((file) => file.name),
    ptyLibNames(opts.platform, opts.arch),
  )
  const file = hit ? embedded.find((candidate) => candidate.name === hit) : undefined
  if (!file) return current && fs.existsSync(current) ? current : undefined

  const bytes = new Uint8Array(await file.arrayBuffer())
  const dir = opts.dir ?? (await cacheDir())
  const dest = path.join(dir, cacheName(file.name, bytes))

  // A path the user set (or a previous run of this helper outside our cache)
  // is trusted as long as it is non-empty. A file inside our own cache is
  // fully ours, so it must match the embedded length — a crash during an
  // earlier write leaves a truncated library that `existsSync` would accept
  // and `dlopen` would then reject.
  const currentSize = current ? sizeOf(current) : undefined
  if (currentSize !== undefined && currentSize > 0) {
    if (path.resolve(path.dirname(current!)) !== path.resolve(dir)) return current
    if (currentSize === bytes.byteLength) return current
  }

  if (sizeOf(dest) !== bytes.byteLength) writeAtomic(dest, bytes)
  env["BUN_PTY_LIB"] = dest
  return dest
}
