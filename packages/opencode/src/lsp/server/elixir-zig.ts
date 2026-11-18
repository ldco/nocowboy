/** LSP servers:
ElixirLS, Zls. */
import type { Info } from "./shared"
import { NearestRoot, log, run } from "./shared"
import path from "path"
import os from "os"
import { Global } from "@nocowboy/core/global"
import { Archive } from "@/util/archive"
import { Filesystem } from "@/util/filesystem"
import { which } from "../../util/which"
import fs from "fs/promises"
import { Process } from "@/util/process"
import { spawn } from "../launch"
import { executable, install, type ArchiveKind } from "./download"
import type { RuntimeFlags } from "@/effect/runtime-flags"

export const ElixirLS: Info = {
  id: "elixir-ls",
  extensions: [".ex", ".exs"],
  root: NearestRoot(["mix.exs", "mix.lock"]),
  async spawn(root, _ctx, flags) {
    let binary = which("elixir-ls")
    if (!binary) {
      const elixirLsPath = path.join(Global.Path.bin, "elixir-ls")
      binary = path.join(
        Global.Path.bin,
        "elixir-ls-master",
        "release",
        process.platform === "win32" ? "language_server.bat" : "language_server.sh",
      )

      if (!(await Filesystem.exists(binary))) {
        const elixir = which("elixir")
        if (!elixir) {
          log.error("elixir is required to run elixir-ls")
          return
        }

        if (flags.disableLspDownload) return
        log.info("downloading elixir-ls from GitHub releases")

        const response = await fetch("https://github.com/elixir-lsp/elixir-ls/archive/refs/heads/master.zip")
        if (!response.ok) return
        const zipPath = path.join(Global.Path.bin, "elixir-ls.zip")
        if (response.body) await Filesystem.writeStream(zipPath, response.body)

        const ok = await Archive.extractZip(zipPath, Global.Path.bin)
          .then(() => true)
          .catch((error) => {
            log.error("Failed to extract elixir-ls archive", { error })
            return false
          })
        if (!ok) return

        await fs.rm(zipPath, {
          force: true,
          recursive: true,
        })

        const cwd = path.join(Global.Path.bin, "elixir-ls-master")
        const env = { MIX_ENV: "prod", ...process.env }
        await Process.run(["mix", "deps.get"], { cwd, env })
        await Process.run(["mix", "compile"], { cwd, env })
        await Process.run(["mix", "elixir_ls.release2", "-o", "release"], { cwd, env })

        log.info(`installed elixir-ls`, {
          path: elixirLsPath,
        })
      }
    }

    return {
      process: spawn(binary, {
        cwd: root,
      }),
    }
  },
}

const ZLS_ASSETS = [
  "zls-x86_64-linux.tar.xz",
  "zls-x86_64-macos.tar.xz",
  "zls-x86_64-windows.zip",
  "zls-aarch64-linux.tar.xz",
  "zls-aarch64-macos.tar.xz",
  "zls-aarch64-windows.zip",
  "zls-x86-linux.tar.xz",
  "zls-x86-windows.zip",
]

/** The zls release asset for this machine, or undefined when zls has no build. */
function zlsAsset(): { name: string; kind: ArchiveKind } | undefined {
  const arch =
    process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch === "ia32" ? "x86" : process.arch
  const platform =
    process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform
  const kind: ArchiveKind = process.platform === "win32" ? "zip" : "tar.xz"
  const name = `zls-${arch}-${platform}.${kind}`
  if (!ZLS_ASSETS.includes(name)) return
  return { name, kind }
}

async function installZls(flags: RuntimeFlags.Info): Promise<string | undefined> {
  if (!which("zig")) {
    log.error("Zig is required to use zls. Please install Zig first.")
    return
  }
  if (flags.disableLspDownload) return
  log.info("downloading zls from GitHub releases")

  const releaseResponse = await fetch("https://api.github.com/repos/zigtools/zls/releases/latest")
  if (!releaseResponse.ok) {
    log.error("Failed to fetch zls release info")
    return
  }
  const release = (await releaseResponse.json()) as {
    assets?: { name?: string; browser_download_url?: string }[]
  }

  const asset = zlsAsset()
  if (!asset) {
    log.error(`Platform ${process.platform} and architecture ${process.arch} is not supported by zls`)
    return
  }
  const url = release.assets?.find((a) => a.name === asset.name)?.browser_download_url
  if (!url) {
    log.error(`Could not find asset ${asset.name} in latest zls release`)
    return
  }

  const archive = path.join(Global.Path.bin, asset.name)
  if (!(await install({ url, label: "zls", archive, kind: asset.kind, dest: Global.Path.bin }))) return

  const bin = path.join(Global.Path.bin, "zls" + (process.platform === "win32" ? ".exe" : ""))
  if (!(await Filesystem.exists(bin))) {
    log.error("Failed to extract zls binary")
    return
  }
  await executable(bin)
  log.info(`installed zls`, { bin })
  return bin
}

export const Zls: Info = {
  id: "zls",
  extensions: [".zig", ".zon"],
  root: NearestRoot(["build.zig"]),
  async spawn(root, _ctx, flags) {
    const bin = which("zls") ?? (await installZls(flags))
    if (!bin) return
    return {
      process: spawn(bin, {
        cwd: root,
      }),
    }
  },
}
