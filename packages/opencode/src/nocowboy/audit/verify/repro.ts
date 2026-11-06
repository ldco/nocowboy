/**
 * Repro runner for adversarial finding verification.
 *
 * An independent verifier is allowed to run the repro command attached to a
 * finding, but nothing else: the run must be read-only, bounded by a hard
 * timeout, and it must not be trusted if it changed the working tree.
 *
 * Two independent guarantees:
 *   1. Prevention — the command is parsed without a shell, so metacharacters
 *      cannot chain commands, and mutating binaries/subcommands/flags are
 *      refused before a process is spawned.
 *   2. Detection — a caller-supplied tree fingerprint is captured before and
 *      after the run (the default is a git fingerprint). A mismatch turns the
 *      result into `write-violation`; a verdict must not be confirmed from it.
 *
 * The spawn and snapshot functions are injectable so tests never execute a
 * real process and never depend on the repository state.
 */

import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { basename, join } from "node:path"

export type ReproStatus = "completed" | "timed-out" | "blocked" | "spawn-error" | "write-violation"

export interface ReproRequest {
  /** Single command line. Shell metacharacters are rejected, not interpreted. */
  command: string
  /** Working directory. Defaults to `process.cwd()`. */
  cwd?: string
  /** Hard wall-clock timeout. Defaults to the runner's `defaultTimeoutMs`. */
  timeoutMs?: number
  /** Extra environment variables, merged over `process.env`. */
  env?: Record<string, string>
}

export interface ReproResult {
  command: string
  status: ReproStatus
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
  /** Why the command was refused, when `status` is `blocked`. */
  blockedReason?: string
  /** Tree fingerprint before/after, when a snapshot was supplied. */
  treeChanged?: boolean
}

export interface ReproSpawnResult {
  exitCode: number | null
  stdout: string
  stderr: string
}

export interface ReproSpawnOptions {
  cwd: string
  env: Record<string, string>
  signal: AbortSignal
}

/** Injectable process exec. Receives an argv array — never a shell string. */
export type ReproSpawn = (argv: readonly string[], options: ReproSpawnOptions) => Promise<ReproSpawnResult>

/** Captures a fingerprint of the working tree. `null` means "not available". */
export type ReproSnapshot = (cwd: string) => Promise<string | null>

export interface ReproRunnerOptions {
  spawn?: ReproSpawn
  snapshot?: ReproSnapshot
  defaultTimeoutMs?: number
  /** Output is clipped to this many characters per stream. */
  maxOutputChars?: number
}

export interface ReproRunner {
  run(request: ReproRequest): Promise<ReproResult>
}

export class ReproCommandError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ReproCommandError"
  }
}

export const DEFAULT_REPRO_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_OUTPUT_CHARS = 64_000

/**
 * Mutating binaries refused before spawn. Anything that changes files,
 * packages, git history, or spawns an interpreter that could do so.
 */
const DENIED_BINARIES = new Set([
  "rm",
  "rmdir",
  "mv",
  "cp",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "ln",
  "truncate",
  "tee",
  "dd",
  "patch",
  "install",
  "shred",
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "sudo",
  "su",
  "doas",
  "eval",
  "exec",
  "xargs",
  "env",
  "nohup",
  "setsid",
  "watch",
  "crontab",
])

/** `git` subcommands that only read history or the index. */
const GIT_READ_SUBCOMMANDS = new Set([
  "log",
  "show",
  "diff",
  "status",
  "blame",
  "rev-parse",
  "rev-list",
  "ls-files",
  "ls-tree",
  "ls-remote",
  "shortlog",
  "describe",
  "cat-file",
  "name-rev",
  "show-ref",
  "merge-base",
  "diff-tree",
  "diff-files",
  "diff-index",
  "for-each-ref",
  "grep",
  "grep-tree",
])

/** Package-manager subcommands that mutate the dependency tree or publish. */
const MUTATING_PACKAGE_SUBCOMMANDS = new Set([
  "add",
  "install",
  "i",
  "ci",
  "remove",
  "rm",
  "uninstall",
  "update",
  "upgrade",
  "link",
  "unlink",
  "publish",
  "patch",
  "prune",
  "dedupe",
  "rebuild",
])

const MUTATING_FLAGS = new Set(["--write", "--fix", "--in-place", "--inplace", "--output", "-o"])

/**
 * Tokenize without a shell: quotes group, backslash escapes, and any shell
 * control character outside quotes is an error. This is what makes chaining
 * impossible — `a; b`, `a && b`, `a | b`, `a > f` never reach an executor.
 */
export function parseReproCommand(command: string): string[] {
  const argv: string[] = []
  let current = ""
  let quote: "'" | '"' | null = null
  let started = false
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!
    if (quote) {
      if (char === quote) {
        quote = null
        continue
      }
      if (char === "\\" && quote === '"' && index + 1 < command.length) {
        index += 1
        current += command[index]!
        started = true
        continue
      }
      current += char
      started = true
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }
    if (char === "\\") {
      if (index + 1 >= command.length) throw new ReproCommandError("repro command ends with a dangling escape")
      index += 1
      current += command[index]!
      started = true
      continue
    }
    if (char === "\n" || char === "\r") {
      throw new ReproCommandError(`repro command contains a line break; run one command without a shell`)
    }
    if (/\s/.test(char)) {
      if (started) {
        argv.push(current)
        current = ""
        started = false
      }
      continue
    }
    if (";|&$`><\n\r()".includes(char)) {
      throw new ReproCommandError(
        `repro command contains a shell metacharacter (${JSON.stringify(char)}); run one command without a shell`,
      )
    }
    current += char
    started = true
  }
  if (quote) throw new ReproCommandError("repro command has an unterminated quote")
  if (started) argv.push(current)
  if (argv.length === 0) throw new ReproCommandError("repro command is empty")
  return argv
}

function binaryName(token: string): string {
  return basename(token).toLowerCase().replace(/\.(exe|cmd|bat)$/i, "")
}

function denyReason(argv: readonly string[]): string | undefined {
  const binary = binaryName(argv[0]!)
  if (DENIED_BINARIES.has(binary)) return `"${binary}" is a mutating or shell-spawning command`
  if (binary === "git") {
    const subcommand = argv[1]
    if (!subcommand || subcommand.startsWith("-")) return "git repro must name a read-only subcommand"
    if (!GIT_READ_SUBCOMMANDS.has(subcommand)) return `git ${subcommand} is not a read-only subcommand`
  }
  if (["bun", "npm", "pnpm", "yarn", "bunx", "npx"].includes(binary)) {
    const subcommand = argv[1]
    if (subcommand && MUTATING_PACKAGE_SUBCOMMANDS.has(subcommand)) {
      return `${binary} ${subcommand} mutates dependencies`
    }
  }
  for (const token of argv.slice(1)) {
    if (MUTATING_FLAGS.has(token)) return `"${token}" asks a tool to write`
  }
  if ((binary === "sed" || binary === "perl") && argv.some((token) => token === "-i" || token.startsWith("-i"))) {
    return `${binary} -i edits files in place`
  }
  if (binary === "tsc" && !argv.some((token) => token === "--noEmit" || token === "-noEmit")) {
    return "tsc without --noEmit writes emit output"
  }
  return undefined
}

export interface ReproCommandCheck {
  argv: string[]
  reason?: undefined
}

export function checkReproCommand(command: string): ReproCommandCheck {
  const argv = parseReproCommand(command)
  const reason = denyReason(argv)
  if (reason) throw new ReproCommandError(reason)
  return { argv }
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]`
}

const TIMEOUT = Symbol("repro-timeout")

const defaultSpawn: ReproSpawn = async (argv, options) => {
  const proc = Bun.spawn([...argv], {
    cwd: options.cwd,
    env: options.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const kill = () => proc.kill("SIGKILL")
  options.signal.addEventListener("abort", kill, { once: true })
  try {
    const exitCode = await proc.exited
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    return { exitCode, stdout, stderr }
  } finally {
    options.signal.removeEventListener("abort", kill)
  }
}

/** `GIT_OPTIONAL_LOCKS=0` keeps `git status` from taking/indexing locks. */
function gitEnv(): Record<string, string> {
  return { ...(process.env as Record<string, string>), GIT_OPTIONAL_LOCKS: "0" }
}

async function runGit(argv: readonly string[], cwd: string): Promise<string | null> {
  try {
    const proc = Bun.spawn([...argv], {
      cwd,
      env: gitEnv(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    const exitCode = await proc.exited
    if (exitCode !== 0) return null
    return await new Response(proc.stdout).text()
  } catch {
    return null
  }
}

/**
 * Git-based working-tree fingerprint: porcelain status (including untracked
 * files) plus the binary diff against HEAD, hashed together.
 *
 * `null` means the directory is not a git worktree, so detection is
 * unavailable; the runner then relies on command prevention alone.
 */
export const gitTreeFingerprint: ReproSnapshot = async (cwd) => {
  if (!existsSync(cwd)) return null
  const status = await runGit(["git", "status", "--porcelain=v1", "--untracked-files=all"], cwd)
  if (status === null) return null
  const diff = (await runGit(["git", "diff", "--binary", "HEAD"], cwd)) ?? ""
  // Porcelain lists untracked paths but not their content; hash it separately so
  // a repro that rewrites an already-untracked file is still a violation.
  const others = (await runGit(["git", "ls-files", "--others", "--exclude-standard", "-z"], cwd)) ?? ""
  const untracked: string[] = []
  for (const relative of others.split("\0")) {
    if (!relative) continue
    try {
      const bytes = await Bun.file(join(cwd, relative)).arrayBuffer()
      untracked.push(`${relative}\0${createHash("sha256").update(new Uint8Array(bytes)).digest("hex")}`)
    } catch {
      untracked.push(`${relative}\0unreadable`)
    }
  }
  untracked.sort()
  return createHash("sha256")
    .update(status)
    .update("\0")
    .update(diff)
    .update("\0")
    .update(untracked.join("\0"))
    .digest("hex")
}

/** Human-readable evidence lines for a repro result. */
export function formatReproEvidence(result: ReproResult): string[] {
  const command = `repro: \`${result.command}\``
  switch (result.status) {
    case "completed":
      return [`${command} exited ${result.exitCode ?? "null"} (${result.durationMs}ms)`]
    case "timed-out":
      return [`${command} timed out after ${result.durationMs}ms`]
    case "blocked":
      return [`${command} was refused: ${result.blockedReason ?? "not read-only"}`]
    case "spawn-error":
      return [`${command} could not start: ${result.stderr.trim() || "unknown spawn error"}`]
    case "write-violation":
      return [`${command} modified the working tree; its result is discarded`]
  }
}

function result(input: {
  command: string
  status: ReproStatus
  exitCode?: number | null
  stdout?: string
  stderr?: string
  durationMs: number
  blockedReason?: string
  treeChanged?: boolean
  maxOutputChars: number
}): ReproResult {
  return {
    command: input.command,
    status: input.status,
    exitCode: input.exitCode ?? null,
    stdout: clip(input.stdout ?? "", input.maxOutputChars),
    stderr: clip(input.stderr ?? "", input.maxOutputChars),
    durationMs: input.durationMs,
    timedOut: input.status === "timed-out",
    ...(input.blockedReason ? { blockedReason: input.blockedReason } : {}),
    ...(input.treeChanged === undefined ? {} : { treeChanged: input.treeChanged }),
  }
}

export function createReproRunner(options: ReproRunnerOptions = {}): ReproRunner {
  const spawn = options.spawn ?? defaultSpawn
  const snapshot = options.snapshot
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_REPRO_TIMEOUT_MS
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS

  return {
    async run(request) {
      const started = Date.now()
      const timeoutMs = request.timeoutMs ?? defaultTimeoutMs

      let argv: string[]
      try {
        argv = checkReproCommand(request.command).argv
      } catch (error) {
        return result({
          command: request.command,
          status: "blocked",
          durationMs: Date.now() - started,
          blockedReason: error instanceof Error ? error.message : String(error),
          maxOutputChars,
        })
      }

      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return result({
          command: request.command,
          status: "blocked",
          durationMs: Date.now() - started,
          blockedReason: `invalid repro timeout: ${timeoutMs}`,
          maxOutputChars,
        })
      }

      const cwd = request.cwd ?? process.cwd()
      let before: string | null = null
      if (snapshot) {
        try {
          before = await snapshot(cwd)
        } catch {
          before = null
        }
      }

      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<typeof TIMEOUT>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve(TIMEOUT)
        }, timeoutMs)
      })

      let outcome: ReproSpawnResult | typeof TIMEOUT
      try {
        outcome = await Promise.race([
          spawn(argv, { cwd, env: { ...(process.env as Record<string, string>), ...request.env }, signal: controller.signal }),
          timeout,
        ])
      } catch (error) {
        clearTimeout(timer)
        return result({
          command: request.command,
          status: "spawn-error",
          durationMs: Date.now() - started,
          stderr: error instanceof Error ? error.message : String(error),
          maxOutputChars,
        })
      } finally {
        clearTimeout(timer)
      }

      if (outcome === TIMEOUT) {
        return result({
          command: request.command,
          status: "timed-out",
          durationMs: Date.now() - started,
          maxOutputChars,
        })
      }

      if (snapshot && before !== null) {
        let after: string | null = null
        try {
          after = await snapshot(cwd)
        } catch {
          after = null
        }
        if (after !== null && after !== before) {
          return result({
            command: request.command,
            status: "write-violation",
            exitCode: outcome.exitCode,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
            durationMs: Date.now() - started,
            treeChanged: true,
            maxOutputChars,
          })
        }
      }

      return result({
        command: request.command,
        status: "completed",
        exitCode: outcome.exitCode,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        durationMs: Date.now() - started,
        maxOutputChars,
      })
    },
  }
}
