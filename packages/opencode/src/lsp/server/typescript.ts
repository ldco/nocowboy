/** LSP servers:
Deno, Typescript. */
import type { Info } from "./shared"
import { NearestRoot, log } from "./shared"
import path from "path"
import { Filesystem } from "@/util/filesystem"
import { Flag } from "@nocowboy/core/flag/flag"
import { which } from "../../util/which"
import { TsCheck } from "../../nocowboy/ts-check"
import { spawn } from "../launch"

export const Deno: Info = {
  id: "deno",
  root: async (file, ctx) => {
    const files = Filesystem.up({
      targets: ["deno.json", "deno.jsonc"],
      start: path.dirname(file),
      stop: ctx.directory,
    })
    const first = await files.next()
    await files.return()
    if (!first.value) return undefined
    return path.dirname(first.value)
  },
  extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs"],
  async spawn(root) {
    const deno = which("deno")
    if (!deno) {
      log.info("deno not found, please install deno first")
      return
    }
    return {
      process: spawn(deno, ["lsp"], {
        cwd: root,
      }),
    }
  },
}

// When NOCOWBOY_EXPERIMENTAL_LSP_TOOL is enabled, spawn tsgo --lsp --stdio as a
// persistent LSP server (full diagnostics, hover, go-to-definition, etc.).
// Otherwise spawn() returns undefined and getClients() in index.ts falls
// through to the lightweight TsClient that shells out to tsgo --noEmit on demand.

export const Typescript: Info = {
  id: "typescript",
  root: NearestRoot(
    ["package-lock.json", "bun.lockb", "bun.lock", "pnpm-lock.yaml", "yarn.lock"],
    ["deno.json", "deno.jsonc"],
  ),
  extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"],
  async spawn(root) {
    if (!Flag.NOCOWBOY_EXPERIMENTAL_LSP_TOOL) return undefined
    const bin = await TsCheck.native_tsgo(root)
    if (!bin) {
      log.info("tsgo native binary not found, falling back to lightweight client")
      return undefined
    }
    log.info("spawning tsgo --lsp", { bin, root })
    return {
      process: spawn(bin, ["--lsp", "--stdio"], { cwd: root }),
    }
  },
}
