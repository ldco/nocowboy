#!/usr/bin/env bun
/**
 * Installs the harness launcher (idempotent).
 *
 * The launcher used to live only in `~/.local/lib/no-cowboy/harness-run.sh`,
 * which meant the running fence had no version. This compiles the versioned
 * source into a self-contained binary, so the installed copy needs no `bun`
 * on PATH at run time, and relinks `~/.local/bin/harness` at it.
 *
 * Running instances are never restarted here — that is the operator's call.
 *
 * Usage:  bun scripts/tools/install-harness.ts
 *         HARNESS_LIB=... HARNESS_BIN=... bun scripts/tools/install-harness.ts
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = path.resolve(import.meta.dir, "../..")
const entry = path.join(root, "scripts/tools/harness-run.ts")
const lib = process.env.HARNESS_LIB ?? path.join(os.homedir(), ".local", "lib", "no-cowboy")
const bin = process.env.HARNESS_BIN ?? path.join(os.homedir(), ".local", "bin")
const artifact = path.join(lib, "harness-run")
const link = path.join(bin, "harness")

fs.mkdirSync(lib, { recursive: true })
fs.mkdirSync(bin, { recursive: true })

const build = Bun.spawnSync(
  ["bun", "build", entry, "--compile", "--outfile", artifact],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
)
if (build.exitCode !== 0) {
  console.error(`install-harness: build failed (exit ${build.exitCode}); nothing installed`)
  process.exit(1)
}
fs.chmodSync(artifact, 0o755)

try {
  fs.rmSync(link, { force: true })
} catch {
  // A missing link is the normal first-install case.
}
fs.symlinkSync(artifact, link)

console.log(`install-harness: installed ${artifact}`)
console.log(`install-harness: linked    ${link} -> ${artifact}`)
console.log("install-harness: running instances were not restarted")
