/** LSP servers:
Tinymist, HLS, JuliaLS. */
import type { Info } from "./shared"
import { NearestRoot, log, run } from "./shared"
import path from "path"
import { Global } from "@nocowboy/core/global"
import { Archive } from "@/util/archive"
import { Filesystem } from "@/util/filesystem"
import { which } from "../../util/which"
import fs from "fs/promises"
import { spawn } from "../launch"
import { executable, install, type ArchiveKind } from "./download"
import type { RuntimeFlags } from "@/effect/runtime-flags"

function tinymistAsset(): { name: string; kind: ArchiveKind; tarArgs: string[] } {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64"
  if (process.platform === "darwin") return { name: `tinymist-${arch}-apple-darwin.tar.gz`, kind: "tar.gz", tarArgs: ["--strip-components=1"] }
  if (process.platform === "win32") return { name: `tinymist-${arch}-pc-windows-msvc.zip`, kind: "zip", tarArgs: [] }
  return { name: `tinymist-${arch}-unknown-linux-gnu.tar.gz`, kind: "tar.gz", tarArgs: ["--strip-components=1"] }
}

async function installTinymist(flags: RuntimeFlags.Info): Promise<string | undefined> {
  if (flags.disableLspDownload) return
  log.info("downloading tinymist from GitHub releases")

  const response = await fetch("https://api.github.com/repos/Myriad-Dreamin/tinymist/releases/latest")
  if (!response.ok) {
    log.error("Failed to fetch tinymist release info")
    return
  }
  const release = (await response.json()) as {
    assets?: { name?: string; browser_download_url?: string }[]
  }

  const asset = tinymistAsset()
  const url = release.assets?.find((a) => a.name === asset.name)?.browser_download_url
  if (!url) {
    log.error(`Could not find asset ${asset.name} in tinymist release`)
    return
  }

  const archive = path.join(Global.Path.bin, asset.name)
  const ok = await install({
    url,
    label: "tinymist",
    archive,
    kind: asset.kind,
    dest: Global.Path.bin,
    tarArgs: asset.tarArgs,
  })
  if (!ok) return

  const bin = path.join(Global.Path.bin, "tinymist" + (process.platform === "win32" ? ".exe" : ""))
  if (!(await Filesystem.exists(bin))) {
    log.error("Failed to extract tinymist binary")
    return
  }
  await executable(bin)
  log.info("installed tinymist", { bin })
  return bin
}

export const Tinymist: Info = {
  id: "tinymist",
  extensions: [".typ", ".typc"],
  root: NearestRoot(["typst.toml"]),
  async spawn(root, _ctx, flags) {
    const bin = which("tinymist") ?? (await installTinymist(flags))
    if (!bin) return
    return {
      process: spawn(bin, { cwd: root }),
    }
  },
}

export const HLS: Info = {
  id: "haskell-language-server",
  extensions: [".hs", ".lhs"],
  root: NearestRoot(["stack.yaml", "cabal.project", "hie.yaml", "*.cabal"]),
  async spawn(root) {
    const bin = which("haskell-language-server-wrapper")
    if (!bin) {
      log.info("haskell-language-server-wrapper not found, please install haskell-language-server")
      return
    }
    return {
      process: spawn(bin, ["--lsp"], {
        cwd: root,
      }),
    }
  },
}

export const JuliaLS: Info = {
  id: "julials",
  extensions: [".jl"],
  root: NearestRoot(["Project.toml", "Manifest.toml", "*.jl"]),
  async spawn(root) {
    const julia = which("julia")
    if (!julia) {
      log.info("julia not found, please install julia first (https://julialang.org/downloads/)")
      return
    }
    return {
      process: spawn(julia, ["--startup-file=no", "--history-file=no", "-e", "using LanguageServer; runserver()"], {
        cwd: root,
      }),
    }
  },
}
