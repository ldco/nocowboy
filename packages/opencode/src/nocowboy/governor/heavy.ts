// Heavy-command classification and the shared semaphore.
//
// `test`, `typecheck`, audit and build are the commands that saturate a laptop.
// They all go through `worktree-runner.ts` (directly or through a `bash -lc`
// verify directive), so classifying there covers the harness without touching
// every call site. The shared governor is process-wide: eight parallel items in
// one server still share one K, which is the point.

import path from "node:path"
import { resolveGovernorLimits, type GovernorLimits } from "./limits"
import { createSemaphore, type SemaphoreStats, type Semaphore } from "./semaphore"

export type HeavyGovernor = {
  acquire(options: { command: string; item?: string; signal?: AbortSignal; onQueued?: () => void }): Promise<{
    waitMs: number
    release(): void
  }>
  stats(): SemaphoreStats
  setLimit(limit: number): void
  /** The effective limit (K). */
  readonly limit: number
}

const SHELLS = new Set(["bash", "sh", "zsh", "dash"])
const PACKAGE_MANAGERS = new Set(["bun", "npm", "pnpm", "yarn", "npx", "bunx"])
const HEAVY_BINARIES = new Set([
  "vitest",
  "jest",
  "mocha",
  "ava",
  "playwright",
  "cypress",
  "puppeteer",
  "tsc",
  "eslint",
  "oxlint",
  "turbo",
  "nx",
  "pytest",
  "tox",
  "nox",
  "phpunit",
  "rspec",
])
const HEAVY_SCRIPTS = /(?:^|[-:_])(test|tests|typecheck|type-check|build|lint|audit|verify|e2e|playwright|integration)(?:$|[-:_])/i

function scriptIsHeavy(script: string): boolean {
  return HEAVY_SCRIPTS.test(script) || /scripts\/(?:verify-roadmap|audit-ci|quality-ratchet|graph-audit|audit-release|perf-check)/.test(script)
}

function directIsHeavy(words: readonly string[]): boolean {
  const first = path.basename(words[0] ?? "").replace(/\.(?:exe|cmd|bat)$/i, "")
  if (!first) return false
  if (first === "git") return false
  if (PACKAGE_MANAGERS.has(first)) {
    const sub = words[1] ?? ""
    if (sub === "test" || sub === "t" || sub === "build") return true
    if (sub === "run" || sub === "run-script") return scriptIsHeavy(words[2] ?? "")
    if (sub === "exec" || sub === "x") return directIsHeavy(words.slice(2))
    return scriptIsHeavy(sub)
  }
  if (HEAVY_BINARIES.has(first)) return true
  if (first === "go" || first === "cargo") {
    const sub = words[1] ?? ""
    return sub === "test" || sub === "build" || sub === "bench"
  }
  if (first === "mvn" || first === "./mvnw") {
    return words.some((word) => word === "test" || word === "verify" || word === "package")
  }
  if (first === "gradle" || first === "./gradlew") {
    return words.some((word) => word === "test" || word === "build" || word === "check")
  }
  if (first === "make") {
    return words.some((word) => /^(?:test|check|build|audit)$/.test(word))
  }
  return false
}

function splitShellWords(command: string): string[] {
  const parts = command.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? []
  return parts.map((part) => {
    if ((part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))) {
      return part.slice(1, -1)
    }
    return part
  })
}

/** Classify one shell command string (a `bash -lc "..."` payload). */
export function isHeavyShellCommand(command: string): boolean {
  for (const segment of command.split(/&&|\|\||;|\|/)) {
    const trimmed = segment.trim()
    if (!trimmed) continue
    // Strip a leading environment assignment (`FOO=bar bun test`).
    const words = splitShellWords(trimmed).filter((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
    if (directIsHeavy(words)) return true
    // `cd dir && bun test` was split above; a nested `sh -c '...'` is rare
    // enough to classify by its remaining words.
    const shellAt = words.findIndex((word) => SHELLS.has(path.basename(word)))
    if (shellAt >= 0) {
      const flag = words.findIndex((word, index) => index > shellAt && (word === "-c" || word === "-lc"))
      if (flag >= 0 && words[flag + 1]) {
        const inner = words.slice(flag + 1).join(" ")
        if (isHeavyShellCommand(inner)) return true
      }
    }
  }
  return false
}

/**
 * True when argv starts a heavy command. `git` is never gated (a commit message
 * that mentions "test" must not wait for a test slot), and a shell command is
 * classified by the command it actually runs.
 */
export function isHeavyCommand(argv: readonly string[]): boolean {
  if (argv.length === 0) return false
  const first = path.basename(argv[0])
  if (first === "git") return false
  if (SHELLS.has(first)) {
    const flag = argv.findIndex((word) => word === "-c" || word === "-lc")
    return flag >= 0 && argv[flag + 1] ? isHeavyShellCommand(argv[flag + 1]) : false
  }
  return directIsHeavy(argv)
}

export function createHeavyGovernor(
  limits: Pick<GovernorLimits, "heavyConcurrency">,
  options: { now?: () => number } = {},
): HeavyGovernor {
  const semaphore: Semaphore = createSemaphore(limits.heavyConcurrency, options)
  return {
    acquire: (input) =>
      semaphore.acquire({
        label: input.command,
        ...(input.item ? { item: input.item } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.onQueued ? { onQueued: input.onQueued } : {}),
      }),
    stats: () => semaphore.stats(),
    setLimit: (limit) => semaphore.setLimit(limit),
    get limit() {
      return semaphore.stats().limit
    },
  }
}

let shared: HeavyGovernor | undefined

/** The process-wide heavy-command governor shared by every runner and audit. */
export function sharedHeavyGovernor(): HeavyGovernor {
  if (!shared) shared = createHeavyGovernor(resolveGovernorLimits())
  return shared
}
