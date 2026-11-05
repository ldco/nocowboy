/**
 * External tool presets for the Git / DB / API screens.
 *
 * The screens never bundle a dependency: they look for a terminal UI binary on
 * PATH, open it through the renderer's suspend/resume path (the same one the
 * external editor uses), and show an install command when it is missing.
 *
 * This module is deliberately pure (no Solid, no process spawning) so the
 * resolution order, argument construction and install hints are unit-testable.
 */
import { which as findOnPath } from "../../util/which"

export type ToolScreen = "git" | "db" | "api"

export type UiPlatform = "linux" | "macos" | "windows"

export type ToolContext = {
  /** Project root the external tool should run in. */
  root: string
  db?: {
    /** Connection URL (postgres://, mysql://, file:...). */
    url?: string
    /** SQLite database file. */
    file?: string
  }
  api?: {
    /** Collection directory for Posting/ATAC. */
    collection?: string
  }
}

export type InstallCommands = Record<UiPlatform, string>

export type ExternalTool = {
  id: string
  label: string
  license: string
  url: string
  install: InstallCommands
  /** Build the command arguments. Never log the result: it can carry credentials. */
  args: (ctx: ToolContext) => string[]
}

export type ToolPreset = {
  screen: ToolScreen
  /** Tried in order. The first binary found on PATH wins. */
  candidates: ExternalTool[]
}

export type Found = {
  status: "found"
  screen: ToolScreen
  tool: ExternalTool
  bin: string
  args: string[]
}

export type Missing = {
  status: "missing"
  screen: ToolScreen
  tool: ExternalTool
  install: InstallCommands
}

export type Resolution = Found | Missing

export const SCREEN_TOOLS: ToolScreen[] = ["git", "db", "api"]

const GIT: ToolPreset = {
  screen: "git",
  candidates: [
    {
      id: "lazygit",
      label: "lazygit",
      license: "MIT",
      url: "https://github.com/jesseduffield/lazygit",
      install: {
        linux: "go install github.com/jesseduffield/lazygit@latest",
        macos: "brew install lazygit",
        windows: "winget install lazygit",
      },
      args: () => [],
    },
    {
      id: "gitui",
      label: "gitui",
      license: "MIT",
      url: "https://github.com/gitui-org/gitui",
      install: {
        linux: "cargo install gitui --locked",
        macos: "brew install gitui",
        windows: "winget install gitui",
      },
      args: () => [],
    },
  ],
}

const DB: ToolPreset = {
  screen: "db",
  candidates: [
    {
      id: "lazysql",
      label: "lazysql",
      license: "MIT",
      url: "https://github.com/jorgerojas26/lazysql",
      install: {
        linux: "go install github.com/jorgerojas26/lazysql@latest",
        macos: "brew install lazysql",
        windows: "go install github.com/jorgerojas26/lazysql@latest",
      },
      // A positional URL connects directly; without one lazysql opens its
      // saved-connection picker, which is the safe default for a bare screen.
      args: (ctx) => {
        const url = ctx.db?.url
        if (url) return [url]
        const file = ctx.db?.file
        if (file) return [file]
        return []
      },
    },
    {
      id: "dblab",
      label: "dblab",
      license: "MIT",
      url: "https://github.com/danvergara/dblab",
      install: {
        linux: "go install github.com/danvergara/dblab@latest",
        macos: "brew install dblab",
        windows: "go install github.com/danvergara/dblab@latest",
      },
      args: (ctx) => {
        const url = ctx.db?.url
        if (url) return ["--url", url]
        const file = ctx.db?.file
        if (file) return ["--url", `file:${file}`]
        return []
      },
    },
    {
      id: "harlequin",
      label: "harlequin",
      license: "MIT",
      url: "https://github.com/tconbeer/harlequin",
      install: {
        linux: "uv tool install harlequin",
        macos: "brew install harlequin",
        windows: "uv tool install harlequin",
      },
      args: (ctx) => {
        const file = ctx.db?.file
        if (file) return [file]
        const url = ctx.db?.url
        if (url) return [url]
        return []
      },
    },
  ],
}

const API: ToolPreset = {
  screen: "api",
  candidates: [
    {
      id: "posting",
      label: "Posting",
      license: "Apache-2.0",
      url: "https://github.com/darrenburns/posting",
      install: {
        linux: "go install github.com/darrenburns/posting/v3/cmd/posting@latest",
        macos: "brew install posting",
        windows: "go install github.com/darrenburns/posting/v3/cmd/posting@latest",
      },
      args: (ctx) => {
        const collection = ctx.api?.collection
        return collection ? ["--collection", collection] : []
      },
    },
    {
      id: "atac",
      label: "ATAC",
      license: "MIT",
      url: "https://github.com/Julien-cpsn/ATAC",
      install: {
        linux: "cargo install atac --locked",
        macos: "brew install atac",
        windows: "cargo install atac --locked",
      },
      args: (ctx) => {
        const collection = ctx.api?.collection
        return collection ? ["--directory", collection] : []
      },
    },
  ],
}

export const PRESETS: Record<ToolScreen, ToolPreset> = { git: GIT, db: DB, api: API }

export function platformOf(platform: NodeJS.Platform = process.platform): UiPlatform {
  if (platform === "darwin") return "macos"
  if (platform === "win32") return "windows"
  return "linux"
}

/** Install commands exactly as declared, so the UI can pick a platform by name. */
export function installCommands(tool: ExternalTool): InstallCommands {
  return tool.install
}

/** Environment override for one screen: NOCOWBOY_GIT_TOOL=lazygit etc. */
export function envOverride(screen: ToolScreen, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = `NOCOWBOY_${screen.toUpperCase()}_TOOL`
  const value = env[key]?.trim()
  return value || undefined
}

function orderedCandidates(preset: ToolPreset, override?: string): ExternalTool[] {
  if (!override) return preset.candidates
  const wanted = override.toLowerCase()
  const first = preset.candidates.filter((tool) => tool.id.toLowerCase() === wanted)
  if (first.length === 0) return preset.candidates
  return [...first, ...preset.candidates.filter((tool) => tool.id.toLowerCase() !== wanted)]
}

/**
 * Resolve the first available tool. `lookup` is injectable so the tests do not
 * depend on what is installed on the machine running them.
 */
export function resolvePreset(
  preset: ToolPreset,
  ctx: ToolContext,
  lookup: (bin: string) => string | null | undefined = findOnPath,
  override?: string,
): Resolution {
  for (const tool of orderedCandidates(preset, override)) {
    const bin = lookup(tool.id)
    if (bin) return { status: "found", screen: preset.screen, tool, bin, args: tool.args(ctx) }
  }
  const tool = orderedCandidates(preset, override)[0]!
  return { status: "missing", screen: preset.screen, tool, install: installCommands(tool) }
}

export function resolveScreen(
  screen: ToolScreen,
  ctx: ToolContext,
  lookup?: (bin: string) => string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Resolution {
  return resolvePreset(PRESETS[screen], ctx, lookup, envOverride(screen, env))
}
