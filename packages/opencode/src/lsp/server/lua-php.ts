/** LSP servers:
LuaLS, PHPIntelephense. */
import type { Info } from "./shared"
import { NearestRoot, log, pathExists, run } from "./shared"
import path from "path"
import os from "os"
import { Global } from "@nocowboy/core/global"
import { Archive } from "@/util/archive"
import { Filesystem } from "@/util/filesystem"
import { which } from "../../util/which"
import { Npm } from "@nocowboy/core/npm"
import fs from "fs/promises"
import { spawn } from "../launch"
import { executable, install, type ArchiveKind } from "./download"
import type { RuntimeFlags } from "@/effect/runtime-flags"

const LUALS_COMBOS = [
  "darwin-arm64.tar.gz",
  "darwin-x64.tar.gz",
  "linux-x64.tar.gz",
  "linux-arm64.tar.gz",
  "win32-x64.zip",
  "win32-ia32.zip",
]

/** The lua-language-server asset for this machine, or undefined when unsupported. */
function lualsAsset(): { name: string; installSuffix: string; kind: ArchiveKind } | undefined {
  const arch =
    process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : process.arch === "ia32" ? "ia32" : process.arch
  const os =
    process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : process.platform === "win32" ? "win32" : process.platform
  const kind: ArchiveKind = process.platform === "win32" ? "zip" : "tar.gz"
  const suffix = `${os}-${arch}.${kind}`
  if (!LUALS_COMBOS.includes(suffix)) return
  return { name: suffix, installSuffix: `${arch}-${os}`, kind }
}

async function installLuaLs(flags: RuntimeFlags.Info): Promise<string | undefined> {
  if (flags.disableLspDownload) return
  log.info("downloading lua-language-server from GitHub releases")

  const releaseResponse = await fetch("https://api.github.com/repos/LuaLS/lua-language-server/releases/latest")
  if (!releaseResponse.ok) {
    log.error("Failed to fetch lua-language-server release info")
    return
  }
  const release = (await releaseResponse.json()) as {
    tag_name?: string
    assets?: { name?: string; browser_download_url?: string }[]
  }

  const asset = lualsAsset()
  if (!asset) {
    log.error(`Platform ${process.platform} and architecture ${process.arch} is not supported by lua-language-server`)
    return
  }
  const name = `lua-language-server-${release.tag_name}-${asset.name}`
  const url = release.assets?.find((a) => a.name === name)?.browser_download_url
  if (!url) {
    log.error(`Could not find asset ${name} in latest lua-language-server release`)
    return
  }

  // Unlike zls, lua-language-server ships supporting files (meta/, locale/, …),
  // so the whole archive is extracted into its own directory.
  const installDir = path.join(Global.Path.bin, `lua-language-server-${asset.installSuffix}`)
  if (await pathExists(installDir)) await fs.rm(installDir, { force: true, recursive: true })
  await fs.mkdir(installDir, { recursive: true })
  if (!(await install({ url, label: "lua-language-server", archive: path.join(Global.Path.bin, `lua-language-server.${asset.kind}`), kind: asset.kind, dest: installDir })))
    return

  const bin = path.join(installDir, "bin", "lua-language-server" + (process.platform === "win32" ? ".exe" : ""))
  if (!(await Filesystem.exists(bin))) {
    log.error("Failed to extract lua-language-server binary")
    return
  }
  await executable(bin)
  log.info(`installed lua-language-server`, { bin })
  return bin
}

export const LuaLS: Info = {
  id: "lua-language-server",
  root: NearestRoot([
    ".luarc.json",
    ".luarc.jsonc",
    ".luacheckrc",
    ".stylua.toml",
    "stylua.toml",
    "selene.toml",
    "selene.yml",
  ]),
  extensions: [".lua"],
  async spawn(root, _ctx, flags) {
    const bin = which("lua-language-server") ?? (await installLuaLs(flags))
    if (!bin) return
    return {
      process: spawn(bin, {
        cwd: root,
      }),
    }
  },
}

export const PHPIntelephense: Info = {
  id: "php intelephense",
  extensions: [".php"],
  root: NearestRoot(["composer.json", "composer.lock", ".php-version"]),
  async spawn(root, _ctx, flags) {
    let binary = which("intelephense")
    const args: string[] = []
    if (!binary) {
      if (flags.disableLspDownload) return
      const resolved = await Npm.which("intelephense")
      if (!resolved) return
      binary = resolved
    }
    args.push("--stdio")
    const proc = spawn(binary, args, {
      cwd: root,
      env: {
        ...process.env,
      },
    })
    return {
      process: proc,
      initialization: {
        telemetry: {
          enabled: false,
        },
      },
    }
  },
}
