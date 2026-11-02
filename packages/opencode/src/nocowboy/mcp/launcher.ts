import * as os from "node:os"
import * as path from "node:path"
import * as fs from "node:fs"
import * as fsp from "node:fs/promises"
import { createRequire } from "node:module"
import * as Log from "@nocowboy/core/util/log"

const LAUNCH_FILE = path.join(os.homedir(), ".nocowboy", "mcp", "launch.json")

const _require = createRequire(import.meta.url)

/** First-party MCP servers are published as `@nocowboy/mcp-<name>` packages. */
export const FIRST_PARTY_MCP_PREFIX = "@nocowboy/mcp-"

/** Third-party convenience defaults (npx/uvx), opted into by name. */
export const DEFAULT_LAUNCHES: Record<string, { command: string } | null> = {
  context7: { command: "npx -y @upstash/context7-mcp" },
  sqlite: { command: "npx mcp-sqlite-server" },
  puppeteer: { command: "npx puppeteer-mcp-claude serve" },
  // Official Chrome DevTools server: performance traces, network and console
  // inspection with source maps. Opt-in (needs a local Chrome), never shipped
  // in the default config: usage statistics and CrUX trace uploads would send
  // user page URLs to Google, and an idle browser proxy costs a process.
  "chrome-devtools": {
    command:
      "npx -y chrome-devtools-mcp@latest --isolated --headless --no-usage-statistics --no-performance-crux",
  },
  // Other first-party MCP servers are published as separate @nocowboy/mcp-<name>
  // packages. They're auto-detected below via require.resolve when installed.
  // Git is deliberately absent: the native Git service covers repository work
  // without spawning an MCP process.
}

/** Absolute paths referenced by a launch command string (quoted paths included). */
export function commandPaths(cmd: string): string[] {
  const tokens = cmd.match(/"([^"]+)"|'([^']+)'|(\S+)/g) ?? []
  return tokens.map((t) => t.replace(/^["']|["']$/g, "")).filter((t) => path.isAbsolute(t))
}

/**
 * False when a command points at an absolute path that no longer exists — the
 * usual symptom of a configuration written before a repository moved. Commands
 * with no absolute paths (npx/uvx/installed binaries) cannot be checked here and
 * are treated as launchable.
 */
export function commandExists(cmd: string): boolean {
  return commandPaths(cmd).every((p) => fs.existsSync(p))
}

/** True when a server name belongs to the first-party `@nocowboy/mcp-*` family. */
export function isFirstPartyMcp(name: string): boolean {
  return name.trim().length > 0 && !Object.hasOwn(DEFAULT_LAUNCHES, name)
}

/** Which tier resolved a server name. */
export type LaunchSource = "launch-json" | "installed" | "default" | "none"

export interface LaunchDeps {
  /** The user's launch.json entry for `name` (command string, or null/undefined). */
  launchJson?: (name: string) => string | null | undefined
  /** The resolved `node <bin>` for an installed `@nocowboy/mcp-<name>`, or null. */
  installedPackage?: (name: string) => string | null
  /** Third-party npx/uvx defaults. */
  defaults?: Record<string, { command: string } | null | undefined>
  /** Called once with the winning source so the caller can log which tier resolved the name. */
  onResolve?: (info: { name: string; source: LaunchSource; command: string | null }) => void
}

/**
 * Pure launch precedence for an MCP server:
 *   1. the user's launch.json entry;
 *   2. an installed first-party `@nocowboy/mcp-<name>` package;
 *   3. a third-party `npx`/`uvx` default;
 *   4. null (no way to launch).
 * An explicit `launch.json` null/`{command:undefined}` falls through — only a
 * concrete command string wins. The winning tier is reported via `onResolve`
 * exactly once, so a name conflict is resolved deterministically and logged.
 */
export function resolveCommand(name: string, deps: LaunchDeps): string | null {
  const fromJson = deps.launchJson?.(name)
  if (typeof fromJson === "string" && fromJson.length > 0) {
    deps.onResolve?.({ name, source: "launch-json", command: fromJson })
    return fromJson
  }

  const installed = deps.installedPackage?.(name)
  if (installed) {
    deps.onResolve?.({ name, source: "installed", command: installed })
    return installed
  }

  const fromDefault = deps.defaults?.[name]?.command ?? null
  deps.onResolve?.({ name, source: fromDefault ? "default" : "none", command: fromDefault })
  return fromDefault
}

export namespace Launcher {
  const log = Log.create({ service: "mcp.launcher" })

  /**
   * The release binary serves the bundled NUTAUSIK MCP server itself
   * (`nocowboy __nutausik`), so a release never needs a separate node process,
   * a package on disk, or an absolute launch.json path. In a source checkout
   * `process.execPath` is `bun`, and the installed-package branch is used.
   */
  function isCompiledNoCowboy(): boolean {
    return path.basename(process.execPath).replace(/\.exe$/i, "") === "nocowboy"
  }

  async function readLaunchJson(name: string): Promise<string | null | undefined> {
    try {
      const raw = await fsp.readFile(LAUNCH_FILE, "utf-8")
      const map = JSON.parse(raw) as Record<string, { command?: string } | null | undefined>
      const entry = map[name]
      if (!entry) return undefined
      return entry.command
    } catch {
      return undefined
    }
  }

  async function resolveInstalled(name: string): Promise<string | null> {
    // `@nocowboy/mcp-<name>` is the published first-party convention; the
    // bare `@nocowboy/<name>` form covers packages that ship their own name
    // (nutausik is `@nocowboy/nutausik`, not `@nocowboy/mcp-nutausik`).
    for (const specifier of [
      `${FIRST_PARTY_MCP_PREFIX}${name}/dist/index.js`,
      `@nocowboy/${name}/dist/index.js`,
    ]) {
      try {
        return `node ${_require.resolve(specifier)}`
      } catch {
        // Try the next convention.
      }
    }
    return null
  }

  export async function command(name: string): Promise<string | null> {
    // Resolve the async sources first, then apply the pure precedence.
    const fromJson = await readLaunchJson(name)
    // A launch.json entry written for a repository that has since moved is not a
    // candidate at all: spawning it only produces MODULE_NOT_FOUND in the MCP log.
    const launchJson = fromJson && commandExists(fromJson) ? fromJson : undefined
    if (fromJson && !launchJson) {
      log.warn("launch.json command points at a missing path, falling through", { name, command: fromJson })
    }
    if (!launchJson && name === "nutausik" && isCompiledNoCowboy()) {
      return `"${process.execPath}" __nutausik`
    }

    const installed = await resolveInstalled(name)
    return resolveCommand(name, {
      launchJson: () => launchJson,
      installedPackage: () => installed,
      defaults: DEFAULT_LAUNCHES,
      onResolve: (info) => log.debug("mcp launch resolved", info),
    })
  }

  export async function save(name: string, cmd: string | null): Promise<void> {
    let map: Record<string, { command: string } | null>
    try {
      const raw = await fsp.readFile(LAUNCH_FILE, "utf-8")
      map = JSON.parse(raw)
    } catch {
      map = {}
    }
    if (cmd !== null) {
      map[name] = { command: cmd }
    } else {
      delete map[name]
    }
    await fsp.mkdir(path.dirname(LAUNCH_FILE), { recursive: true })
    await fsp.writeFile(LAUNCH_FILE, JSON.stringify(map, null, 2))
  }
}
