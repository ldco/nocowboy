/**
 * bun-pty loads its Rust library with `dlopen`. In a compiled binary the
 * `require` it uses resolves to a virtual /$bunfs/... path, which `dlopen`
 * cannot open — the library has to be materialised on disk first. These tests
 * pin the selection, the content-addressed cache name, the atomic write and the
 * `BUN_PTY_LIB` contract without needing a compiled binary.
 */
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { embeddedBaseName, pickEmbedded, preparePtyLib, ptyLibNames, type EmbeddedFile } from "../../src/pty/native-lib"

const dirs: string[] = []

function tmpdir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pty-native-lib-"))
  dirs.push(dir)
  return dir
}

function embedded(name: string, content: string): EmbeddedFile {
  const blob = new Blob([content])
  return { name, arrayBuffer: () => blob.arrayBuffer() }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe("pty native library selection", () => {
  test("names follow bun-pty's platform order", () => {
    expect(ptyLibNames("linux", "x64")).toStrictEqual(["librust_pty.so"])
    expect(ptyLibNames("linux", "arm64")).toStrictEqual(["librust_pty_arm64.so", "librust_pty.so"])
    expect(ptyLibNames("darwin", "x64")).toStrictEqual(["librust_pty.dylib"])
    expect(ptyLibNames("darwin", "arm64")).toStrictEqual(["librust_pty_arm64.dylib", "librust_pty.dylib"])
    expect(ptyLibNames("win32", "x64")).toStrictEqual(["rust_pty.dll"])
  })

  test("the bundler hash and any directory are stripped before matching", () => {
    expect(embeddedBaseName("librust_pty-6h2x94h6.so")).toBe("librust_pty.so")
    expect(embeddedBaseName("B:/~BUN/root/librust_pty-6h2x94h6.so")).toBe("librust_pty.so")
    expect(embeddedBaseName("librust_pty_arm64-6h2x94h6.dylib")).toBe("librust_pty_arm64.dylib")
    expect(embeddedBaseName("librust_pty.so")).toBe("librust_pty.so")
  })

  test("arm64 prefers the arm64 build and falls back to the generic one", () => {
    const both = ["librust_pty-a1b2c3d4.so", "librust_pty_arm64-e5f6g7h8.so"]
    expect(pickEmbedded(both, ptyLibNames("linux", "arm64"))).toBe("librust_pty_arm64-e5f6g7h8.so")
    expect(pickEmbedded(["librust_pty-a1b2c3d4.so"], ptyLibNames("linux", "arm64"))).toBe(
      "librust_pty-a1b2c3d4.so",
    )
    expect(pickEmbedded(both, ptyLibNames("linux", "x64"))).toBe("librust_pty-a1b2c3d4.so")
  })

  test("a library for another platform is not picked", () => {
    expect(pickEmbedded(["rust_pty-a1b2c3d4.dll"], ptyLibNames("linux", "x64"))).toBeUndefined()
  })
})

describe("preparePtyLib", () => {
  test("a working BUN_PTY_LIB wins and nothing is written", async () => {
    const dir = tmpdir()
    const existing = path.join(dir, "already-there.so")
    fs.writeFileSync(existing, "x")
    const env: Record<string, string | undefined> = { BUN_PTY_LIB: existing }
    const dest = await preparePtyLib({
      embedded: [embedded("librust_pty-6h2x94h6.so", "embedded")],
      env,
      dir: path.join(dir, "cache"),
    })
    expect(dest).toBe(existing)
    expect(env["BUN_PTY_LIB"]).toBe(existing)
    expect(fs.existsSync(path.join(dir, "cache"))).toBe(false)
  })

  test("a stale BUN_PTY_LIB pointing at a missing file is replaced by the extracted one", async () => {
    const dir = tmpdir()
    const env: Record<string, string | undefined> = { BUN_PTY_LIB: path.join(dir, "gone.so") }
    const dest = await preparePtyLib({
      embedded: [embedded("librust_pty-6h2x94h6.so", "embedded-bytes")],
      env,
      dir: path.join(dir, "cache"),
    })
    expect(dest).toStartWith(path.join(dir, "cache"))
    expect(env["BUN_PTY_LIB"]).toBe(dest!)
    expect(fs.readFileSync(dest!, "utf8")).toBe("embedded-bytes")
  })

  test("the extracted file is executable and named after its content", async () => {
    const dir = tmpdir()
    const env: Record<string, string | undefined> = {}
    const dest = await preparePtyLib({
      embedded: [embedded("librust_pty-6h2x94h6.so", "content")],
      env,
      dir,
      platform: "linux",
      arch: "x64",
    })
    expect(dest).toBeString()
    expect(path.basename(dest!)).toMatch(/^librust_pty-[0-9a-f]{16}\.so$/)
    expect(fs.statSync(dest!).size).toBe(Buffer.byteLength("content"))
    if (process.platform !== "win32") expect(fs.statSync(dest!).mode & 0o111).not.toBe(0)
  })

  test("a second call reuses the same file instead of rewriting it", async () => {
    const dir = tmpdir()
    const env: Record<string, string | undefined> = {}
    const options = {
      embedded: [embedded("librust_pty-6h2x94h6.so", "content")],
      env,
      dir,
      platform: "linux" as const,
      arch: "x64",
    }
    const first = await preparePtyLib(options)
    const second = await preparePtyLib(options)
    expect(second).toBe(first)
    expect(fs.readdirSync(dir)).toStrictEqual([path.basename(first!)])
    expect(fs.statSync(second!).size).toBe(Buffer.byteLength("content"))
  })

  test("a truncated file is rewritten to the full length", async () => {
    const dir = tmpdir()
    const env: Record<string, string | undefined> = {}
    const embeddedFile = embedded("librust_pty-6h2x94h6.so", "0123456789")
    const first = await preparePtyLib({ embedded: [embeddedFile], env, dir, platform: "linux", arch: "x64" })
    fs.truncateSync(first!, 3)
    const second = await preparePtyLib({ embedded: [embeddedFile], env, dir, platform: "linux", arch: "x64" })
    expect(second).toBe(first)
    expect(fs.readFileSync(second!, "utf8")).toBe("0123456789")
  })

  test("development runs are a no-op", async () => {
    const dir = tmpdir()
    const env: Record<string, string | undefined> = {}
    expect(await preparePtyLib({ embedded: [], env, dir })).toBeUndefined()
    expect(env["BUN_PTY_LIB"]).toBeUndefined()
  })

  test("an embedded set without the pty library leaves the environment alone", async () => {
    const dir = tmpdir()
    const env: Record<string, string | undefined> = {}
    expect(
      await preparePtyLib({ embedded: [embedded("other-a1b2c3d4.so", "x")], env, dir, platform: "linux", arch: "x64" }),
    ).toBeUndefined()
    expect(env["BUN_PTY_LIB"]).toBeUndefined()
  })
})
