/** LSP servers:
KotlinLS. */
import type { Info } from "./shared"
import { NearestRoot, log } from "./shared"
import path from "path"
import os from "os"
import { Global } from "@nocowboy/core/global"
import { Archive } from "@/util/archive"
import { Filesystem } from "@/util/filesystem"
import fs from "fs/promises"
import { spawn } from "../launch"
import { executable, install } from "./download"
import type { RuntimeFlags } from "@/effect/runtime-flags"

const KOTLIN_COMBOS = ["mac-x64", "mac-aarch64", "linux-x64", "linux-aarch64", "win-x64", "win-aarch64"]

/** The kotlin-lsp release coordinates for this machine, or undefined when unsupported. */
function kotlinCombo(): { os: string; arch: string } | undefined {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x64" : process.arch
  const os =
    process.platform === "darwin" ? "mac" : process.platform === "linux" ? "linux" : process.platform === "win32" ? "win" : process.platform
  if (!KOTLIN_COMBOS.includes(`${os}-${arch}`)) return
  return { os, arch }
}

async function installKotlinLs(distPath: string, launcherScript: string, flags: RuntimeFlags.Info) {
  if (flags.disableLspDownload) return
  log.info("Downloading Kotlin Language Server from GitHub.")

  const releaseResponse = await fetch("https://api.github.com/repos/Kotlin/kotlin-lsp/releases/latest")
  if (!releaseResponse.ok) {
    log.error("Failed to fetch kotlin-lsp release info")
    return
  }
  const release = (await releaseResponse.json()) as { name?: string }
  const version = release.name?.replace(/^v/, "")
  if (!version) {
    log.error("Could not determine Kotlin LSP version from release")
    return
  }
  const combo = kotlinCombo()
  if (!combo) {
    log.error(`Platform ${process.platform}/${process.arch} is not supported by Kotlin LSP`)
    return
  }

  await fs.mkdir(distPath, { recursive: true })
  const assetName = `kotlin-lsp-${version}-${combo.os}-${combo.arch}.zip`
  const url = `https://download-cdn.jetbrains.com/kotlin-lsp/${version}/${assetName}`
  if (!(await install({ url, label: "Kotlin Language Server", archive: path.join(distPath, "kotlin-ls.zip"), kind: "zip", dest: distPath })))
    return

  await executable(launcherScript)
  log.info("Installed Kotlin Language Server", { path: launcherScript })
}

export const KotlinLS: Info = {
  id: "kotlin-ls",
  extensions: [".kt", ".kts"],
  root: async (file, ctx) => {
    // 1) Directory with .idea (JetBrains project root)
    const ideaRoot = await NearestRoot([".idea"])(file, ctx)
    if (ideaRoot && ideaRoot !== ctx.directory) return ideaRoot
    // 2) Gradle wrapper (strong root signal)
    const wrapperRoot = await NearestRoot(["gradlew", "gradlew.bat"])(file, ctx)
    if (wrapperRoot) return wrapperRoot
    // 3) Single-project or module-level build
    const buildRoot = await NearestRoot(["build.gradle.kts", "build.gradle"])(file, ctx)
    if (buildRoot) return buildRoot
    // 4) Maven fallback
    return NearestRoot(["pom.xml"])(file, ctx)
  },
  async spawn(root, _ctx, flags) {
    const distPath = path.join(Global.Path.bin, "kotlin-ls")
    const launcherScript =
      process.platform === "win32" ? path.join(distPath, "kotlin-lsp.cmd") : path.join(distPath, "kotlin-lsp.sh")
    if (!(await Filesystem.exists(launcherScript))) {
      await installKotlinLs(distPath, launcherScript, flags)
    }
    if (!(await Filesystem.exists(launcherScript))) {
      log.error(`Failed to locate the Kotlin LS launcher script in the installed directory: ${distPath}.`)
      return
    }
    return {
      process: spawn(launcherScript, ["--stdio"], {
        cwd: root,
      }),
    }
  },
}
