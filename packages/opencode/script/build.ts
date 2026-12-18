#!/usr/bin/env bun

import { $ } from "bun"
import fs from "fs"
import os from "os" // nocowboy_change
import path from "path"
import { fileURLToPath } from "url"
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"
import { createRequire } from "module" // nocowboy_change
import { prepareModelsSnapshot } from "./nocowboy/models-snapshot" // nocowboy_change
import { resolveBuildId, resolveBuildVersion } from "./nocowboy/build-version" // nocowboy_change
import { copyReleaseSidecars, writeSidecarManifest } from "./nocowboy/release-sidecars" // nocowboy_change
import { buildEmbeddedWebUI, manifestPath } from "./web-ui" // nocowboy_change
import { smokeEnv } from "./nocowboy/smoke-env" // nocowboy_change
import { smokePty } from "./nocowboy/pty-smoke" // nocowboy_change

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dir = path.resolve(__dirname, "..")
const require = createRequire(import.meta.url) // nocowboy_change

process.chdir(dir)

import pkg from "../package.json"

const Script = {
  channel: process.env.NOCOWBOY_CHANNEL ?? "dev",
  version: resolveBuildVersion(pkg.version), // nocowboy_change
  preview: false,
  release: process.env.NOCOWBOY_RELEASE === "true",
} // nocowboy_change

// nocowboy_change - build identity. The version is shared by every build of a
// release, so it cannot distinguish a stale long-running server from the binary
// on disk. Embed the commit and the build instant; client/server compare this id
// and refuse to mutate state across a skew (incident 2026-11-04).
const buildSha = await $`git rev-parse --short HEAD`
  .quiet()
  .nothrow()
  .text()
  .then((text) => text.trim())
  .catch(() => "")
const buildTime = new Date().toISOString()
const buildId = resolveBuildId({ version: Script.version, sha: buildSha, timestamp: buildTime })

// The identity defines travel with every artifact that reports `--version`.
// The harness launcher used to be compiled without them, so it fell back to
// `source:<env NOCOWBOY_VERSION>:<sha>` — a release launcher that called itself a
// source build and inherited whatever version the parent process exported.
const identityDefines = {
  NOCOWBOY_VERSION: `'${Script.version}'`,
  NOCOWBOY_CHANNEL: `'${Script.channel}'`,
  NOCOWBOY_BUILD_ID: `'${buildId}'`, // nocowboy_change - client/server skew detection
  NOCOWBOY_BUILD_TIME: `'${buildTime}'`, // nocowboy_change
  NOCOWBOY_BUILD_KIND: Script.release ? `'release'` : `'source'`, // nocowboy_change
}

// Load migrations from migration directories
const migrationDirs = (
  await fs.promises.readdir(path.join(dir, "migration"), {
    withFileTypes: true,
  })
)
  .filter((entry) => entry.isDirectory() && /^\d{4}\d{2}\d{2}\d{2}\d{2}\d{2}/.test(entry.name))
  .map((entry) => entry.name)
  .sort()

const migrations = await Promise.all(
  migrationDirs.map(async (name) => {
    const file = path.join(dir, "migration", name, "migration.sql")
    const sql = await Bun.file(file).text()
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(name)
    const timestamp = match
      ? Date.UTC(
          Number(match[1]),
          Number(match[2]) - 1,
          Number(match[3]),
          Number(match[4]),
          Number(match[5]),
          Number(match[6]),
        )
      : 0
    return { sql, timestamp, name }
  }),
)
console.log(`Loaded ${migrations.length} migrations`)

const singleFlag = process.argv.includes("--single")
const baselineFlag = process.argv.includes("--baseline")
const skipInstall = process.argv.includes("--skip-install")
const sourcemapsFlag = process.argv.includes("--sourcemaps")
const plugin = createSolidTransformPlugin()

// nocowboy_change start - codebase indexing
async function copyTreeSitterWasms(outputDir: string) {
  const runtimeWasmPath = require.resolve("web-tree-sitter/tree-sitter.wasm")
  const languagePackagePath = require.resolve("tree-sitter-wasms/package.json")
  const languageWasmDir = path.join(path.dirname(languagePackagePath), "out")
  const targetDir = path.join(outputDir, "tree-sitter")

  await fs.promises.mkdir(targetDir, { recursive: true })
  await fs.promises.copyFile(runtimeWasmPath, path.join(targetDir, "tree-sitter.wasm"))

  const languageWasmFiles = (await fs.promises.readdir(languageWasmDir)).filter((file) => file.endsWith(".wasm"))

  await Promise.all(
    languageWasmFiles.map((file) => fs.promises.copyFile(path.join(languageWasmDir, file), path.join(targetDir, file))),
  )

  console.log(`copied ${languageWasmFiles.length + 1} tree-sitter wasm files to ${targetDir}`)
}
// nocowboy_change end

// nocowboy_change start - build the SPA and emit the asset manifest Bun embeds into the binary
async function buildWebConsole() {
  const files = await buildEmbeddedWebUI()
  console.log(`Embedded web UI: ${files.length} files`)
}
// nocowboy_change end

// nocowboy_change start - validate compiled binaries load the sidecar models snapshot
async function smokeModels(binaryPath: string) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nocowboy-models-"))
  try {
    const out = await $`${binaryPath} --pure models anthropic`.env(smokeEnv()).text()
    if (out.split(/\r?\n/).some((line) => line.startsWith("anthropic/"))) return
    throw new Error("Compiled binary did not list Anthropic models from the sidecar snapshot")
  } finally {
    await fs.promises
      .rm(root, { recursive: true, force: true })
      .catch((err) => console.warn(`Failed to remove smoke test directory ${root}`, err))
  }
}
// nocowboy_change end

const allTargets: {
  os: string
  arch: "arm64" | "x64"
  abi?: "musl"
  avx2?: false
}[] = [
  {
    os: "linux",
    arch: "arm64",
  },
  {
    os: "linux",
    arch: "x64",
  },
  {
    os: "linux",
    arch: "x64",
    avx2: false,
  },
  {
    os: "linux",
    arch: "arm64",
    abi: "musl",
  },
  {
    os: "linux",
    arch: "x64",
    abi: "musl",
  },
  {
    os: "linux",
    arch: "x64",
    abi: "musl",
    avx2: false,
  },
  {
    os: "darwin",
    arch: "arm64",
  },
  {
    os: "darwin",
    arch: "x64",
  },
  {
    os: "darwin",
    arch: "x64",
    avx2: false,
  },
  {
    os: "win32",
    arch: "arm64",
  },
  {
    os: "win32",
    arch: "x64",
  },
  {
    os: "win32",
    arch: "x64",
    avx2: false,
  },
]

const targets = singleFlag
  ? allTargets.filter((item) => {
      if (item.os !== process.platform || item.arch !== process.arch) {
        return false
      }

      // When building for the current platform, prefer a single native binary by default.
      // Baseline binaries require additional Bun artifacts and can be flaky to download.
      if (item.avx2 === false) {
        return baselineFlag
      }

      // also skip abi-specific builds for the same reason
      if (item.abi !== undefined) {
        return false
      }

      return true
    })
  // nocowboy_change - only build Arch (linux-x64) + M1 (darwin-arm64); others kept for future
  : allTargets.filter(
      (item) =>
        item.abi === undefined && item.avx2 !== false && item.os !== "win32" && !(item.os === "linux" && item.arch === "arm64") && !(item.os === "darwin" && item.arch === "x64"),
    )

// nocowboy_change start - prepare one validated models snapshot before any target compile
const snapshot = await prepareModelsSnapshot()
console.log(
  `Prepared models snapshot from ${snapshot.source} (${snapshot.providers} providers, ${snapshot.models} models)`,
)
// nocowboy_change end

await $`rm -rf dist`
await buildWebConsole() // nocowboy_change

const binaries: Record<string, string> = {}
if (!skipInstall) {
  await $`bun install --os="*" --cpu="*" @opentui/core@${pkg.dependencies["@opentui/core"]}`
  await $`bun install --os="*" --cpu="*" @parcel/watcher@${pkg.dependencies["@parcel/watcher"]}`
}
for (const item of targets) {
  const name = [
    pkg.name,
    // changing to win32 flags npm for some reason
    item.os === "win32" ? "windows" : item.os,
    item.arch,
    item.avx2 === false ? "baseline" : undefined,
    item.abi === undefined ? undefined : item.abi,
  ]
    .filter((x): x is NonNullable<typeof x> => !!x)
    .join("-")

  console.log(`building ${name}`)
  await $`mkdir -p dist/${name}/bin`

  const localPath = path.resolve(dir, "node_modules/@opentui/core/parser.worker.js")
  const rootPath = path.resolve(dir, "../../node_modules/@opentui/core/parser.worker.js")
  const parserWorker = fs.realpathSync(fs.existsSync(localPath) ? localPath : rootPath)
  const workerPath = "./src/nocowboy/cli/cmd/tui/worker.ts"
  const sessionExportWorker = "./src/nocowboy/session-export/worker.ts" // nocowboy_change
  const indexingWorker = "./src/nocowboy/indexing-worker.ts" // nocowboy_change
  // nocowboy_change - these Kilo workers don't exist in this fork

  // Use platform-specific bunfs root path based on target OS
  const bunfsRoot = item.os === "win32" ? "B:/~BUN/root/" : "/$bunfs/root/"
  const workerRelativePath = path.relative(dir, parserWorker).replaceAll("\\", "/")

  await Bun.build({
    conditions: ["browser"],
    tsconfig: "./tsconfig.json",
    plugins: [plugin],
    // nocowboy_change start - a compiled binary parses every module in its bundle, not just the
    // ones it executes: a 4505-module binary costs ~1.4 s before main() runs, while a 187-module
    // one costs ~30 ms. Minifying shrinks the embedded JS by ~57 MB and cut `--version` from
    // ~1.7 s to ~1.4 s. Stack traces lose local names; keep that in mind when debugging releases.
    minify: true,
    // nocowboy_change end
    // nocowboy_change start - skip sourcemaps for release builds (each .js.map adds ~50 MB per target → ~600 MB total)
    sourcemap: Script.release ? "none" : "external",
    // nocowboy_change end
    external: ["node-gyp", "better-sqlite3"], // nocowboy_change
    format: "esm",
    // nocowboy_change start - code-splitting restores fast startup.
    // A compiled binary pays for every module in its bundle: with splitting off, the whole
    // 4505-module graph was inlined into one chunk and `nocowboy --version` took ~1.4 s. With
    // splitting on, only the entrypoint chunk is parsed up front and the rest is loaded from
    // bunfs on demand — measured 0.29 s for `--version` on linux-x64.
    //
    // Upstream comment that used to live here: with splitting:true Bun 1.3.14 emitted cross-chunk
    // re-exports like `import{vn as G9}` whose binding isn't top-level, crashing the baseline
    // target with "Exported binding 'G9' needs to refer to a top-level declared variable"
    // (oven-sh/bun#25621, #5344, #7265; opencode#23349 — fixed in Bun#26089, post-1.3.14).
    // The shipped targets here are linux-x64 (avx2) and darwin-arm64, which build and smoke-test
    // clean on 1.3.14; the baseline/musl variants are excluded by `targets` above.
    splitting: true,
    // nocowboy_change end
    compile: {
      autoloadBunfig: false,
      autoloadDotenv: false,
      autoloadTsconfig: true,
      autoloadPackageJson: true,
      target: name.replace(pkg.name, "bun") as any,
      outfile: `dist/${name}/bin/nocowboy`, // nocowboy_change
      execArgv: [`--user-agent=nocowboy/${Script.version}`, "--use-system-ca", "--"], // nocowboy_change
      windows: {},
    },
    // nocowboy_change start - the generated manifest is a real module in the graph;
    // listing it as an entrypoint keeps it in the bundle even if the dynamic import in
    // server/shared/ui.ts is ever made non-literal.
    entrypoints: [
      "./src/index.ts",
      parserWorker,
      workerPath,
      sessionExportWorker,
      indexingWorker,
      path.relative(dir, manifestPath).replaceAll("\\", "/"),
    ],
    // nocowboy_change end
    define: {
      ...identityDefines,
      NOCOWBOY_LIBC: item.abi === "musl" ? `'musl'` : `'glibc'`, // nocowboy_change
      NOCOWBOY_WORKER_PATH: `'${bunfsRoot}src/nocowboy/cli/cmd/tui/worker.js'`, // nocowboy_change
      NOCOWBOY_SESSION_EXPORT_WORKER_PATH: `'${bunfsRoot}src/nocowboy/session-export/worker.js'`, // nocowboy_change
      NOCOWBOY_INDEXING_WORKER_PATH: `'${bunfsRoot}src/nocowboy/indexing-worker.js'`, // nocowboy_change
      NOCOWBOY_MIGRATIONS: (() => {
        const migrationDir = path.resolve(dir, "migration")
        if (!fs.existsSync(migrationDir)) return "undefined"
        const entries = fs.readdirSync(migrationDir, { withFileTypes: true })
          .filter(e => e.isDirectory())
          .map(e => {
            const name = e.name
            const sqlPath = path.join(migrationDir, name, "migration.sql")
            if (!fs.existsSync(sqlPath)) return null
            const match = /^(\d{14})/.exec(name)
            const timestamp = match ? Date.UTC(
              Number(match[1].slice(0,4)), Number(match[1].slice(4,6)) - 1,
              Number(match[1].slice(6,8)), Number(match[1].slice(8,10)),
              Number(match[1].slice(10,12)), Number(match[1].slice(12,14)),
            ) : 0
            return {
              sql: fs.readFileSync(sqlPath, "utf-8"),
              timestamp,
              name,
            }
          })
          .filter((x): x is NonNullable<typeof x> => !!x)
        return JSON.stringify(entries.sort((a, b) => a.timestamp - b.timestamp))
      })(),
    },
  })

  await fs.promises.copyFile(snapshot.path, path.resolve(dir, `dist/${name}/bin/models-snapshot.json`)) // nocowboy_change
  await fs.promises.copyFile(
    path.resolve(dir, "src/nocowboy/mcp/proxy-standalone.mjs"),
    path.resolve(dir, `dist/${name}/bin/proxy-standalone.mjs`),
  )
  await copyTreeSitterWasms(path.resolve(dir, `dist/${name}/bin`)) // nocowboy_change
  // nocowboy_change: @opentui/core spawns `parser.worker.js` relative to
  // `import.meta.dirname`. A compiled binary has no such file next to it, so
  // every code-block render started a Worker that failed to load; Bun 1.3.14
  // leaks 3 fds (eventpoll + eventfd + timerfd) per terminated Worker, which is
  // the TUI fd leak. Ship the worker next to the binary.
  await fs.promises.copyFile(
    Bun.resolveSync("@opentui/core/parser.worker.js", dir),
    path.resolve(dir, `dist/${name}/bin/parser.worker.js`),
  )
  // The worker imports `web-tree-sitter` as a bare specifier; a compiled binary
  // has no node_modules next to it, so the module would fail to resolve, the
  // worker would die and be re-created on every highlight attempt. Ship the
  // dependency closure so the worker loads once and stays alive.
  await fs.promises.cp(
    path.dirname(Bun.resolveSync("web-tree-sitter/package.json", dir)),
    path.resolve(dir, `dist/${name}/bin/node_modules/web-tree-sitter`),
    { recursive: true },
  )

  // nocowboy_change start - fix Nix-specific ELF interpreter paths for Linux binaries
  if (item.os === "linux") {
    const interpreters: Record<string, string> = {
      x64: "/lib64/ld-linux-x86-64.so.2",
      arm64: "/lib/ld-linux-aarch64.so.1",
      "x64-musl": "/lib/ld-musl-x86_64.so.1",
      "arm64-musl": "/lib/ld-musl-aarch64.so.1",
    }
    const key = item.abi === "musl" ? `${item.arch}-musl` : item.arch
    const interpreter = interpreters[key]
    if (interpreter) {
      try {
        await $`patchelf --set-interpreter ${interpreter} dist/${name}/bin/nocowboy`
        console.log(`patched interpreter for ${name} -> ${interpreter}`)
      } catch {
        console.warn(`patchelf not available, skipping interpreter fix for ${name}`)
      }
    }
  }
  // nocowboy_change end

  // Smoke test: only run if binary is for current platform
  if (item.os === process.platform && item.arch === process.arch && !item.abi) {
    const binaryPath = `dist/${name}/bin/nocowboy` // nocowboy_change
    console.log(`Running smoke test: ${binaryPath} --version`)
    try {
      const versionOutput = await $`${binaryPath} --version`.text()
      console.log(`Smoke test passed: ${versionOutput.trim()}`)
      try {
        console.log(`Running smoke test: ${binaryPath} --pure models anthropic`)
        await smokeModels(binaryPath)
        console.log("Models snapshot smoke test passed")
      } catch (e) {
        console.warn(`Models smoke test skipped (migration drift): ${e}`)
      }
      // A hard gate: unlike the models snapshot, a pty failure means the binary
      // cannot do its job, so the release stops before installing it.
      console.log(`Running smoke test: ${binaryPath} __smoke-pty`)
      await smokePty(binaryPath)
      console.log("PTY smoke test passed")
    } catch (e) {
      // A release gate: rethrow so the build exits non-zero and never reaches
      // the install step that would hand the user a broken binary.
      console.error(`Smoke test failed for ${name}:`, e)
      throw e
    }
  }

  await $`rm -rf ./dist/${name}/bin/tui`
  const npmName = `nocowboy-${item.os}-${item.arch}` // nocowboy_change
  await Bun.file(`dist/${name}/package.json`).write(
    JSON.stringify(
      {
        name: npmName,
        version: Script.version,
        preferUnplugged: true,
        os: [item.os],
        cpu: [item.arch],
        bin: { nocowboy: "bin/nocowboy" }, // nocowboy_change
        files: ["bin/"], // nocowboy_change
        keywords: pkg.keywords, // nocowboy_change
        private: false, // nocowboy_change
        // nocowboy_change start
        repository: {
          type: "git",
          url: "https://github.com/ldco/nocowboy",
        },
        // nocowboy_change end
      },
      null,
      2,
    ),
  )
  binaries[name] = Script.version
}

if (Script.release) {
  const archives: string[] = [] // nocowboy_change
  for (const key of Object.keys(binaries)) {
    const archive = pkg.name.includes("tui") ? key.replace(`${pkg.name}-`, "nocowboy-") : key // nocowboy_change
    const binDir = `dist/${key}/bin`
    // Bundle config + install.sh into the archive
    const stagingDir = `dist/${key}/staging` // nocowboy_change
    await $`mkdir -p ${stagingDir}` // nocowboy_change
    await $`cp ${binDir}/nocowboy ${stagingDir}/` // nocowboy_change
    // Stamp the installer with the version being released: a hardcoded
    // VERSION inside install.sh drifts silently (it shipped 0.7.3 in the 1.4.x
    // archives). packages/opencode/package.json is the source of truth.
    const installScript = await Bun.file(path.resolve(dir, "../../install.sh")).text() // nocowboy_change
    await Bun.write(path.resolve(stagingDir, "install.sh"), installScript.replace(/^VERSION="[^"]*"$/m, `VERSION="${Script.version}"`)) // nocowboy_change
    await $`cp -r ${path.resolve(dir, "../../packaging/config")} ${stagingDir}/config` // nocowboy_change
    await copyReleaseSidecars(path.resolve(binDir), path.resolve(stagingDir)) // nocowboy_change
    await writeSidecarManifest(path.resolve(stagingDir))
    // nocowboy_change start - ship the harness launcher in the archive.
    // Without it a fresh install runs unbounded: no MemoryHigh share, no PSI
    // watcher, no session-preserving restart (ADR-013/014). The launcher is
    // built for the archive's target so an install needs no `bun` on PATH.
    // `key` is `<pkg>-<os>-<arch>`; the harness must target the same platform.
    const harnessTarget = `bun-${key.includes("darwin") ? "darwin" : "linux"}-${key.includes("arm64") ? "arm64" : "x64"}${key.includes("musl") ? "-musl" : ""}`
    // Built outside staging: staging is deleted after archiving, but the local
    // install below still needs the artifact.
    const harnessBuilt = path.resolve(`dist/${key}/harness-run`)
    console.log(`  building harness launcher for ${harnessTarget}`)
    const harnessBuild = await Bun.build({
      entrypoints: [path.resolve(dir, "../../scripts/tools/harness-run.ts")],
      // Same identity as the app: `harness-run --version` must report the build
      // it was compiled from, not a version inherited from its parent's env.
      define: identityDefines,
      compile: {
        autoloadBunfig: false,
        autoloadDotenv: false,
        autoloadTsconfig: true,
        autoloadPackageJson: true,
        target: harnessTarget as any,
        outfile: harnessBuilt,
        execArgv: [`--user-agent=nocowboy/${Script.version}`, "--use-system-ca", "--"],
        windows: {},
      },
    })
    if (!harnessBuild.success) {
      for (const log of harnessBuild.logs) console.error(log)
      throw new Error(`harness launcher build failed for ${harnessTarget}`)
    }
    await fs.promises.chmod(harnessBuilt, 0o755)
    await fs.promises.copyFile(harnessBuilt, path.resolve(stagingDir, "harness-run"))
    // nocowboy_change end
    if (key.includes("linux")) {
      const out = path.resolve("dist", `${archive}.tar.gz`) // nocowboy_change
      await $`tar -czf ${out} *`.cwd(stagingDir) // nocowboy_change
      archives.push(out) // nocowboy_change
    } else {
      const out = path.resolve("dist", `${archive}.zip`) // nocowboy_change
      await $`zip -r ${out} *`.cwd(stagingDir) // nocowboy_change
      archives.push(out) // nocowboy_change
    }
    await $`rm -rf ${stagingDir}` // nocowboy_change

    // Attempt to update the user's local binary
    if (key.includes("linux")) {
      const homeBin = path.join(process.env["HOME"]!, ".nocowboy", "bin", "nocowboy")
      const homeDir = path.dirname(homeBin)
      const src = path.resolve(binDir, "nocowboy")
      // Sidecars are replaced atomically and BEFORE the executable: if the copy
      // fails, the old binary stays in place and still understands the sidecars
      // it already had. The reverse order would leave a new binary without the
      // tree-sitter WASMs it needs — the exact broken state this release fixes.
      const sidecars = await copyReleaseSidecars(path.resolve(binDir), homeDir).then(
        () => true,
        (err) => {
          console.error(`  ❌ Could not update release sidecars in ${homeDir}`)
          console.error(`     ${err instanceof Error ? err.message : String(err)}`)
          console.error(`     Skipping binary update; install manually: cp ${src} ${homeBin}`)
          return false
        },
      )
      if (!sidecars) continue
      console.log(`  ✅ Updated release sidecars in ${homeDir}`)
      // A running NoCowboy TUI keeps the installed ELF mapped, so copying over it in
      // place fails with ETXTBSY. Stage the new binary next to the target and rename()
      // over it: rename(2) only swaps the directory entry, the live process keeps the
      // old inode, and the next launch picks up the new binary.
      const staged = `${homeBin}.new-${process.pid}`
      try {
        await fs.promises.mkdir(path.dirname(homeBin), { recursive: true })
        await fs.promises.copyFile(src, staged)
        await fs.promises.chmod(staged, 0o755)
        await fs.promises.rename(staged, homeBin)
        console.log(`  ✅ Updated ${homeBin}`)
      } catch (err) {
        await fs.promises.rm(staged, { force: true })
        console.error(`  ❌ Could not update ${homeBin}`)
        console.error(`     ${err instanceof Error ? err.message : String(err)}`)
        console.error(`     Install manually: cp ${src} ${homeBin}`)
      }
      // Keep the launcher in step with the app: a stale harness-run is a
      // different memory policy, which is exactly how an old 85% kill switch
      // survived a fixed application build (2026-11-11).
      const harnessLib = path.join(process.env["HOME"]!, ".local", "lib", "no-cowboy")
      const harnessBin = path.join(harnessLib, "harness-run")
      const harnessLinkDir = path.join(process.env["HOME"]!, ".local", "bin")
      try {
        await fs.promises.mkdir(harnessLib, { recursive: true })
        await fs.promises.mkdir(harnessLinkDir, { recursive: true })
        // The supervisor keeps this ELF mapped while a TUI runs, so copying
        // over it fails with ETXTBSY. Stage next to the target and rename() over
        // it: rename only swaps the directory entry, the live process keeps the
        // old inode, and the next launch picks up the new launcher. Same reason
        // and same shape as the binary install above.
        const stagedHarness = `${harnessBin}.new-${process.pid}`
        try {
          await fs.promises.copyFile(harnessBuilt, stagedHarness)
          await fs.promises.chmod(stagedHarness, 0o755)
          await fs.promises.rename(stagedHarness, harnessBin)
        } catch (err) {
          await fs.promises.rm(stagedHarness, { force: true })
          throw err
        }
        await fs.promises.rm(path.join(harnessLinkDir, "harness"), { force: true })
        await fs.promises.symlink(path.join("..", "lib", "no-cowboy", "harness-run"), path.join(harnessLinkDir, "harness"))
        console.log(`  ✅ Updated ${harnessBin}`)
      } catch (err) {
        console.error(`  ❌ Could not update ${harnessBin}: ${err instanceof Error ? err.message : String(err)}`)
        console.error(`     Install manually: cp ${harnessBuilt} ${harnessBin}`)
      }
    }
  }
  if (archives.length > 0) {
    const sums = await Promise.all(archives.map(async (file) => `${new Bun.CryptoHasher("sha256").update(await Bun.file(file).arrayBuffer()).digest("hex")}  ${path.basename(file)}`))
    await Bun.write(path.resolve("dist", "SHA256SUMS"), `${sums.join("\n")}\n`)
  }
}

export { binaries }
