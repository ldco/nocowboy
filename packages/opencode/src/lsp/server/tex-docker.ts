/** LSP servers:
TexLab, DockerfileLS. */
import type { Info } from "./shared"
import { NearestRoot, log, run } from "./shared"
import path from "path"
import { Global } from "@nocowboy/core/global"
import { Archive } from "@/util/archive"
import { Filesystem } from "@/util/filesystem"
import { which } from "../../util/which"
import { Npm } from "@nocowboy/core/npm"
import fs from "fs/promises"
import { spawn } from "../launch"
import { executable, install, type ArchiveKind } from "./download"
import type { RuntimeFlags } from "@/effect/runtime-flags"

function texlabAsset(): { name: string; kind: ArchiveKind } {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64"
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux"
  const kind: ArchiveKind = process.platform === "win32" ? "zip" : "tar.gz"
  return { name: `texlab-${arch}-${os}.${kind}`, kind }
}

async function installTexLab(flags: RuntimeFlags.Info): Promise<string | undefined> {
  if (flags.disableLspDownload) return
  log.info("downloading texlab from GitHub releases")

  const response = await fetch("https://api.github.com/repos/latex-lsp/texlab/releases/latest")
  if (!response.ok) {
    log.error("Failed to fetch texlab release info")
    return
  }
  const release = (await response.json()) as {
    tag_name?: string
    assets?: { name?: string; browser_download_url?: string }[]
  }
  if (!release.tag_name?.replace("v", "")) {
    log.error("texlab release did not include a version tag")
    return
  }

  const asset = texlabAsset()
  const url = release.assets?.find((a) => a.name === asset.name)?.browser_download_url
  if (!url) {
    log.error(`Could not find asset ${asset.name} in texlab release`)
    return
  }

  const archive = path.join(Global.Path.bin, asset.name)
  if (!(await install({ url, label: "texlab", archive, kind: asset.kind, dest: Global.Path.bin }))) return

  const bin = path.join(Global.Path.bin, "texlab" + (process.platform === "win32" ? ".exe" : ""))
  if (!(await Filesystem.exists(bin))) {
    log.error("Failed to extract texlab binary")
    return
  }
  await executable(bin)
  log.info("installed texlab", { bin })
  return bin
}

export const TexLab: Info = {
  id: "texlab",
  extensions: [".tex", ".bib"],
  root: NearestRoot([".latexmkrc", "latexmkrc", ".texlabroot", "texlabroot"]),
  async spawn(root, _ctx, flags) {
    const bin = which("texlab") ?? (await installTexLab(flags))
    if (!bin) return
    return {
      process: spawn(bin, {
        cwd: root,
      }),
    }
  },
}

export const DockerfileLS: Info = {
  id: "dockerfile",
  extensions: [".dockerfile", "Dockerfile"],
  root: async (_file, ctx) => ctx.directory,
  async spawn(root, _ctx, flags) {
    let binary = which("docker-langserver")
    const args: string[] = []
    if (!binary) {
      if (flags.disableLspDownload) return
      const resolved = await Npm.which("dockerfile-language-server-nodejs")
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
    }
  },
}
