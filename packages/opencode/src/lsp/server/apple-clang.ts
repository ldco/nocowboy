/** LSP servers:
SourceKit, Clangd. */
import type { Info } from "./shared"
import { NearestRoot, log, output, run } from "./shared"
import path from "path"
import { Global } from "@nocowboy/core/global"
import { Archive } from "@/util/archive"
import { Filesystem } from "@/util/filesystem"
import { which } from "../../util/which"
import fs from "fs/promises"
import { spawn } from "../launch"
import { executable, install } from "./download"
import type { RuntimeFlags } from "@/effect/runtime-flags"

export const SourceKit: Info = {
  id: "sourcekit-lsp",
  extensions: [".swift", ".objc", "objcpp"],
  root: NearestRoot(["Package.swift", "*.xcodeproj", "*.xcworkspace"]),
  async spawn(root) {
    // Check if sourcekit-lsp is available in the PATH
    // This is installed with the Swift toolchain
    const sourcekit = which("sourcekit-lsp")
    if (sourcekit) {
      return {
        process: spawn(sourcekit, {
          cwd: root,
        }),
      }
    }

    // If sourcekit-lsp not found, check if xcrun is available
    // This is specific to macOS where sourcekit-lsp is typically installed with Xcode
    if (!which("xcrun")) return

    const lspLoc = await output(["xcrun", "--find", "sourcekit-lsp"])

    if (lspLoc.code !== 0) return

    const bin = lspLoc.text.trim()

    return {
      process: spawn(bin, {
        cwd: root,
      }),
    }
  },
}

/** A clangd binary already on this machine: PATH, the bin dir, or a versioned install. */
async function locateClangd(): Promise<string | undefined> {
  const fromPath = which("clangd")
  if (fromPath) return fromPath

  const ext = process.platform === "win32" ? ".exe" : ""
  const direct = path.join(Global.Path.bin, "clangd" + ext)
  if (await Filesystem.exists(direct)) return direct

  const entries = await fs.readdir(Global.Path.bin, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (!entry.name.startsWith("clangd_")) continue
    const candidate = path.join(Global.Path.bin, entry.name, "bin", "clangd" + ext)
    if (await Filesystem.exists(candidate)) return candidate
  }
}

/** The release asset matching this platform and tag, preferring zip over tar.xz. */
function clangdAsset(
  assets: { name?: string; browser_download_url?: string }[],
  tag: string,
  token: string,
): { name: string; url: string } | undefined {
  const valid = (item: { name?: string; browser_download_url?: string }) =>
    !!item.name && !!item.browser_download_url && item.name.includes(token) && item.name.includes(tag)
  const asset =
    assets.find((item) => valid(item) && item.name?.endsWith(".zip")) ??
    assets.find((item) => valid(item) && item.name?.endsWith(".tar.xz")) ??
    assets.find(valid)
  if (!asset?.name || !asset.browser_download_url) return
  return { name: asset.name, url: asset.browser_download_url }
}

async function installClangd(flags: RuntimeFlags.Info): Promise<string | undefined> {
  if (flags.disableLspDownload) return
  log.info("downloading clangd from GitHub releases")

  const releaseResponse = await fetch("https://api.github.com/repos/clangd/clangd/releases/latest")
  if (!releaseResponse.ok) {
    log.error("Failed to fetch clangd release info")
    return
  }
  const release = (await releaseResponse.json()) as {
    tag_name?: string
    assets?: { name?: string; browser_download_url?: string }[]
  }

  const tag = release.tag_name
  if (!tag || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(tag)) {
    log.error("clangd release did not include a tag name")
    return
  }
  const tokens: Record<string, string> = { darwin: "mac", linux: "linux", win32: "windows" }
  const token = tokens[process.platform] ?? ""
  if (!token) {
    log.error(`Platform ${process.platform} is not supported by clangd auto-download`)
    return
  }

  const asset = clangdAsset(release.assets ?? [], tag, token)
  if (!asset) {
    log.error("clangd could not match release asset", { tag, platform: process.platform })
    return
  }

  const zip = asset.name.endsWith(".zip")
  const archive = path.join(Global.Path.bin, zip ? "clangd.zip" : "clangd.tar.xz")
  const ok = await install({
    url: asset.url,
    label: "clangd",
    archive,
    kind: zip ? "zip" : "tar.xz",
    dest: Global.Path.bin,
  })
  if (!ok) return

  const ext = process.platform === "win32" ? ".exe" : ""
  const bin = path.join(Global.Path.bin, "clangd_" + tag, "bin", "clangd" + ext)
  if (!(await Filesystem.exists(bin))) {
    log.error("Failed to extract clangd binary")
    return
  }
  await executable(bin)
  await fs.unlink(path.join(Global.Path.bin, "clangd")).catch(() => {})
  await fs.symlink(bin, path.join(Global.Path.bin, "clangd")).catch(() => {})
  log.info(`installed clangd`, { bin })
  return bin
}

export const Clangd: Info = {
  id: "clangd",
  root: NearestRoot(["compile_commands.json", "compile_flags.txt", ".clangd"]),
  extensions: [".c", ".cpp", ".cc", ".cxx", ".c++", ".h", ".hpp", ".hh", ".hxx", ".h++"],
  async spawn(root, _ctx, flags) {
    const bin = (await locateClangd()) ?? (await installClangd(flags))
    if (!bin) return
    return {
      process: spawn(bin, ["--background-index", "--clang-tidy"], {
        cwd: root,
      }),
    }
  },
}
