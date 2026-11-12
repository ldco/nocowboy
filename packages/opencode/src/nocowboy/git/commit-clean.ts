/**
 * One-click "commit clean": stage the whole working tree, write a commit
 * message, commit, and report the short SHA. Afterwards the tree is clean —
 * that is what the name promises.
 *
 * Deliberate limits:
 *  - nothing is deleted: no `git clean`, no `git reset --hard`; an untracked
 *    file either goes into the commit or (when sensitive) blocks it;
 *  - hooks run (`git commit` without `--no-verify`), so the repo's own
 *    pre-commit quality gates and gitleaks still decide;
 *  - a suspicious credential file (`.env`, private keys) refuses the commit and
 *    unstages what this call staged, because one click must not publish a secret.
 */

import * as Log from "@nocowboy/core/util/log"

const log = Log.create({ service: "commit-clean" })

export type CommitCleanResult = {
  ok: boolean
  /** Nothing was committed because the tree was already clean. */
  clean?: boolean
  message: string
  sha?: string
  subject?: string
  files?: number
  /**
   * True when the model did not return a usable message and the subject/body
   * was derived from the staged paths. The commit is still safe; the caller
   * should say that the description is a fallback, not a model analysis.
   */
  fallback?: boolean
}

export type GitRun = { code: number; out: string; err: string }

/**
 * Live progress for a one-click commit. The chat turns this into a streaming
 * message: without it the button looked frozen for the whole model call and
 * every pre-commit hook.
 */
export type CommitPhase = "start" | "stage" | "generate" | "commit" | "output" | "stall" | "done" | "error" | "cancelled"

export interface CommitProgress {
  phase: CommitPhase
  /** Human-readable Russian line, already formatted for the UI. */
  line: string
  /** Stable step key for callers that want to localize or filter. */
  step?: string
  elapsedMs?: number
  idleMs?: number
  /** Raw git output is streamed unbuffered; this is the chunk (output phase). */
  chunk?: string
}

export type CommitDeps = {
  generate?: (root: string) => Promise<string>
  /** Cancels the running git child and its hooks. */
  signal?: AbortSignal
  /** Called for every visible step and every git output chunk. */
  onProgress?: (event: CommitProgress) => void
  /** Warn after this much silence while git runs its hooks (default: 30000). */
  stallMs?: number
}

const DEFAULT_STALL_MS = 30_000

/** Kill the process group so pre-commit hooks (bash → bun → tests) die too. */
function killTree(pid: number, signal: NodeJS.Signals): void {
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal)
      return
    } catch {
      // Fall through to the direct pid.
    }
  }
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone.
  }
}

/**
 * Async on purpose: `git commit` runs the repository hooks (quality ratchet,
 * gitleaks), which can take minutes. A synchronous spawn would block the whole
 * server worker — SSE, other sessions and Stop included.
 *
 * stdout/stderr are read as they arrive (not buffered until exit), so hook
 * lines reach the UI while the command is still running.
 */
async function run(
  args: string[],
  cwd: string,
  options: { signal?: AbortSignal; onOutput?: (chunk: string) => void } = {},
): Promise<GitRun> {
  if (options.signal?.aborted) return { code: 130, out: "", err: "cancelled" }
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      // A commit must never wait for an editor or a credential prompt.
      GIT_TERMINAL_PROMPT: "0",
      GIT_EDITOR: "true",
      GIT_SEQUENCE_EDITOR: "true",
      GIT_PAGER: "cat",
      GIT_MERGE_AUTOEDIT: "no",
      GCM_INTERACTIVE: "never",
    },
  })
  let out = ""
  let err = ""
  const read = async (stream: ReadableStream<Uint8Array> | undefined, name: "stdout" | "stderr") => {
    if (!stream) return
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value, { stream: true })
        if (!chunk) continue
        if (name === "stdout") out += chunk
        else err += chunk
        try {
          options.onOutput?.(chunk)
        } catch {
          // A UI callback must never break the commit.
        }
      }
    } catch {
      // A killed child closes its pipes abruptly; expected on cancel.
    }
  }
  const onAbort = () => killTree(proc.pid, "SIGTERM")
  if (options.signal) {
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener("abort", onAbort, { once: true })
  }
  const [code] = await Promise.all([
    proc.exited,
    read(proc.stdout as ReadableStream<Uint8Array> | undefined, "stdout"),
    read(proc.stderr as ReadableStream<Uint8Array> | undefined, "stderr"),
  ])
  options.signal?.removeEventListener("abort", onAbort)
  return { code: code ?? 1, out, err }
}

const SENSITIVE_NAMES = new Set(["id_rsa", "id_ed25519", "credentials.json", "secrets.json"])

/** `.env` and its variants, but not the committed templates. */
export function isSensitivePath(filePath: string): boolean {
  const name = (filePath.split("/").pop() ?? filePath).toLowerCase()
  if (name === ".env") return true
  if (name.startsWith(".env.")) return !/\.(example|sample|template|dist)$/.test(name)
  if (/\.(pem|key|p12|pfx)$/.test(name)) return true
  return SENSITIVE_NAMES.has(name)
}

/**
 * A path-derived summary used only when the model is unreachable or returns a
 * low-information message. It must never be the whole message "chore: update
 * 65 files": the subject names the areas, and the body lists the paths.
 */
function areaLabel(file: string): string {
  const lower = file.toLowerCase()
  if (lower.startsWith("docs/") || lower.endsWith(".md")) return "docs"
  if (/\.(test|spec)\./.test(lower) || lower.includes("/test/") || lower.startsWith("test/")) return "tests"
  if (lower.startsWith("packages/")) {
    const pkg = file.split("/")[1] ?? "packages"
    if (lower.includes("/cli/cmd/tui/") || lower.includes("/components/")) return `${pkg} tui`
    if (lower.includes("/roadmap/") || lower.includes("/autopilot/")) return `${pkg} roadmap`
    if (lower.includes("/nocowboy/harness/")) return `${pkg} harness`
    if (lower.includes("/session/")) return `${pkg} session`
    return pkg
  }
  if (
    lower.startsWith("scripts/") ||
    lower.startsWith("packaging/") ||
    lower.startsWith(".husky/") ||
    lower.startsWith(".nocowboy/") ||
    lower === "package.json" ||
    lower === "tsconfig.json"
  ) {
    return "tooling"
  }
  // A root-level file has no directory scope: naming it after the file would put
  // "b.ts" in the subject as a scope.
  return file.includes("/") ? (file.split("/")[0] ?? "root") : "repo"
}

function areaCounts(files: string[]): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>()
  for (const file of files) {
    const label = areaLabel(file)
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export function deterministicMessage(files: string[]): string {
  const areas = areaCounts(files)
  const only = areas.length === 1 ? areas[0]!.label : undefined
  // Last resort, used only when the diff itself is unreadable: describe the
  // composition honestly. "refresh <areas>" was rejected as low quality, and a
  // fallback must not emit the shape the model is refused for.
  const subject =
    only === "docs"
      ? `docs: ${files.length} documentation file${files.length === 1 ? "" : "s"} staged`
      : only === "tests"
        ? `test: ${files.length} test file${files.length === 1 ? "" : "s"} staged`
        : `chore(files): ${areas
            .slice(0, 3)
            .map((area) => `${area.label} ${area.count}`)
            .join(", ")}${areas.length > 3 ? ", and more" : ""}`

  const shown = files.slice(0, 20)
  const rest = files.length > shown.length ? [`  ... and ${files.length - shown.length} more`] : []
  return [
    subject,
    "",
    "Summary derived from the staged paths because the model did not produce a usable message.",
    "",
    "Areas:",
    ...areas.map((area) => `- ${area.label}: ${area.count} file${area.count === 1 ? "" : "s"}`),
    "",
    "Changed paths:",
    ...shown.map((file) => `  ${file}`),
    ...rest,
  ].join("\n")
}

/** Names too generic to describe anything: they appear in every diff. */
const GENERIC_NAMES = new Set([
  "start",
  "finish",
  "run",
  "main",
  "get",
  "set",
  "init",
  "close",
  "open",
  "read",
  "write",
  "update",
  "apply",
  "create",
  "remove",
])

interface ChangeSignal {
  /** What kind of thing was added: a table is stronger evidence than a helper. */
  kind: "table" | "index" | "doc" | "const" | "function" | "type" | "test" | "script"
  name: string
}

interface FileChange {
  file: string
  area: string
  added: number
  removed: number
  signals: ChangeSignal[]
}

/** `git diff --numstat` lines: additions, deletions, path. */
function parseNumstat(out: string): Map<string, { added: number; removed: number }> {
  const stats = new Map<string, { added: number; removed: number }>()
  for (const line of out.split("\n")) {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
    if (!match) continue
    const file = match[3]
    if (!file) continue
    const added = match[1] === "-" ? 0 : Number(match[1])
    const removed = match[2] === "-" ? 0 : Number(match[2])
    stats.set(file, { added, removed })
  }
  return stats
}

/**
 * A signal is something the diff adds that a reader can recognise: a table, an
 * ADR heading, a threshold constant, an exported declaration, a test name. The
 * fallback message is built from these, not from the paths — a path list says
 * where the change is, these say what it does.
 */
function signalOf(line: string, file: string, kindOfFile: string): ChangeSignal | undefined {
  // Each match is narrowed through a local name: a regex group is `string |
  // undefined`, and asserting it away is the pattern the ratchet counts.
  const tableName = /^\+CREATE TABLE [`"]?([A-Za-z0-9_]+)/.exec(line)?.[1]
  if (tableName) return { kind: "table", name: tableName }
  const indexName = /^\+CREATE INDEX [`"]?([A-Za-z0-9_]+)/.exec(line)?.[1]
  if (indexName) return { kind: "index", name: indexName }
  if (kindOfFile === "docs") {
    const heading = /^\+#{2,4}\s+(.+?)\s*$/.exec(line)?.[1]
    if (heading) return { kind: "doc", name: heading }
  }
  if (kindOfFile === "tooling" && /package\.json$/.test(file)) {
    const scriptName = /^\+\s*"([a-z:_-]+)":\s*"/.exec(line)?.[1]
    if (scriptName) return { kind: "script", name: scriptName }
  }
  const fnName = /^\+\s*export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/.exec(line)?.[1]
  if (fnName && !GENERIC_NAMES.has(fnName)) return { kind: "function", name: fnName }
  const typeName = /^\+\s*export\s+(?:interface|type|class)\s+([A-Za-z0-9_$]+)/.exec(line)?.[1]
  if (typeName && !GENERIC_NAMES.has(typeName)) return { kind: "type", name: typeName }
  const constantName = /^\+\s*export\s+const\s+([A-Z][A-Z0-9_]{3,})\s*=/.exec(line)?.[1]
  if (constantName) return { kind: "const", name: constantName }
  const testName = /^\+\s*(?:test|it)\(\s*["'`]([^"'`]{6,70})/.exec(line)?.[1]
  if (testName) return { kind: "test", name: testName }
  return undefined
}

/** Group the diff by area, keeping the signals that describe the change. */
function parsePatch(out: string, stats: Map<string, { added: number; removed: number }>): FileChange[] {
  const byFile = new Map<string, FileChange>()
  let current: FileChange | undefined
  for (const line of out.split("\n")) {
    if (line.startsWith("+++ b/")) {
      const file = line.slice("+++ b/".length)
      const area = areaLabel(file)
      current = {
        file,
        area,
        added: stats.get(file)?.added ?? 0,
        removed: stats.get(file)?.removed ?? 0,
        signals: [],
      }
      byFile.set(file, current)
      continue
    }
    if (!current) continue
    const signal = signalOf(line, current.file, current.area)
    if (!signal) continue
    if (current.signals.some((existing) => existing.kind === signal.kind && existing.name === signal.name)) continue
    if (current.signals.length < 4) current.signals.push(signal)
  }
  return [...byFile.values()]
}

const SIGNAL_WEIGHT: Record<ChangeSignal["kind"], number> = {
  table: 0,
  doc: 1,
  const: 2,
  script: 3,
  type: 4,
  function: 5,
  index: 6,
  test: 7,
}

function describeSignal(signal: ChangeSignal): string {
  if (signal.kind === "table") return `${signal.name} table`
  if (signal.kind === "doc") return clip(signal.name, 72)
  if (signal.kind === "test") return clip(signal.name, 60)
  return signal.name
}

/**
 * The fallback that reads the change, not the file list.
 *
 * `deterministicMessage` can only name areas, and a commit of 20 files across
 * docs, source and tests became "chore: refresh opencode, tests, docs and more"
 * (2026-11-12) — a message that describes nothing. This reads the staged diff
 * and names what was added: the table, the ADR heading, the threshold constant.
 * It is still a fallback (the model writes the real narrative), but it is a
 * true description of the content, and `isLowQuality` now rejects the old shape.
 */
/** Cut on a word boundary: a subject ending mid-word reads as a bug. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, max - 1)
  const space = head.lastIndexOf(" ")
  const body = space > max * 0.6 ? head.slice(0, space) : head
  return `${body.trimEnd()}\u2026`
}

export async function stagedMessage(root: string, files: string[]): Promise<string> {
  const numstat = await run(["diff", "--cached", "--numstat"], root)
  const patch = await run(["diff", "--cached", "-U0", "--no-color", "--no-ext-diff"], root)
  if (numstat.code !== 0 || patch.code !== 0) return deterministicMessage(files)

  const changes = parsePatch(patch.out, parseNumstat(numstat.out))
  if (changes.length === 0) return deterministicMessage(files)

  const areas = new Map<string, { files: number; added: number; removed: number; signals: ChangeSignal[] }>()
  for (const change of changes) {
    const area = areas.get(change.area) ?? { files: 0, added: 0, removed: 0, signals: [] }
    area.files++
    area.added += change.added
    area.removed += change.removed
    for (const signal of change.signals) {
      if (area.signals.some((existing) => existing.kind === signal.kind && existing.name === signal.name)) continue
      if (area.signals.length < 6) area.signals.push(signal)
    }
    areas.set(change.area, area)
  }

  const ordered = [...areas.entries()].sort((a, b) => b[1].files - a[1].files || a[0].localeCompare(b[0]))
  const ranked = ordered
    .flatMap(([label, area]) => area.signals.map((signal) => ({ label, signal })))
    .sort((a, b) => SIGNAL_WEIGHT[a.signal.kind] - SIGNAL_WEIGHT[b.signal.kind])
  const novel = ranked.some(({ signal }) => ["table", "function", "type", "const"].includes(signal.kind))
  const scope = (ordered.find(([label]) => label !== "docs" && label !== "tests") ?? ordered[0])?.[0] ?? "repo"
  const type = ordered.length === 1 && scope === "docs" ? "docs" : ordered.length === 1 && scope === "tests" ? "test" : novel ? "feat" : "fix"
  const names: string[] = []
  for (const { signal } of ranked) {
    const text = describeSignal(signal)
    if (names.some((existing) => existing.includes(text))) continue
    names.push(text)
    if (names.join(", ").length > 80) break
  }
  const phrase = clip(names.slice(0, 3).join(", ") || `${changes.length} files across ${ordered.length} areas`, 80)
  const subject = clip(`${type}(${scope}): ${phrase}`, 100)

  const totalAdded = changes.reduce((sum, change) => sum + change.added, 0)
  const totalRemoved = changes.reduce((sum, change) => sum + change.removed, 0)
  const body: string[] = ["", "Areas:"]
  for (const [label, area] of ordered) {
    body.push(`- ${label}: ${area.files} file${area.files === 1 ? "" : "s"} (+${area.added}/-${area.removed})`)
    for (const signal of area.signals.slice(0, 3)) body.push(`  - ${describeSignal(signal)}`)
  }
  body.push("", `Changed paths (${changes.length}):`, ...changes.slice(0, 12).map((change) => `  ${change.file}`))
  if (changes.length > 12) body.push(`  ... and ${changes.length - 12} more`)
  body.push("", `${changes.length} files changed, +${totalAdded}/-${totalRemoved}`)
  return [subject, ...body].join("\n")
}

/**
 * A model can return something syntactically conventional but useless. Reject
 * it so the caller falls back to `stagedMessage` instead of putting
 * "chore: update 65 files" into history.
 */
export function isLowQuality(message: string, fileCount: number): boolean {
  const trimmed = message.trim()
  if (!trimmed) return true
  const subject = trimmed.split("\n")[0]!.trim()
  // "chore: refresh opencode, tests, docs and more" described nothing: it names
  // areas. The count form and the area-list form are both rejected.
  if (/^(chore|docs|test)(\([^)]*\))?: (update|refresh|change)\b/i.test(subject)) return true
  // A multi-file change without a body is a file list, not an analysis.
  return fileCount > 3 && !trimmed.includes("\n\n")
}

/**
 * The message generator pulls in the provider/LLM layer, which imports the
 * session services that import this module. A static import therefore creates a
 * module cycle (`Cannot access 'defaultLayer' before initialization` when the
 * server worker boots). Resolving it lazily at call time breaks the cycle and
 * keeps the TUI worker startable.
 */
async function defaultGenerate(root: string): Promise<string> {
  const { generateCommitMessage } = await import("@/nocowboy/commit-message")
  return (await generateCommitMessage({ path: root })).message
}

function failure(step: string, result: GitRun): string {
  const detail = (result.err || result.out).trim().split("\n").slice(-4).join("\n")
  return `${step} failed${detail ? `:\n${detail}` : ""}`
}

/**
 * Commit everything. `deps.generate` exists so tests can prove the flow without
 * a provider; the real call goes through the existing commit-message generator.
 *
 * Every stage is reported through `deps.onProgress`, including raw git output.
 * The caller renders those events live, so the user never stares at a frozen
 * button while the model writes a message or a pre-commit hook runs.
 */
export async function commitWorkingTree(root: string, deps: CommitDeps = {}): Promise<CommitCleanResult> {
  const started = Date.now()
  let lastOutput = Date.now()
  const elapsed = () => Date.now() - started
  const emit = (
    phase: CommitPhase,
    line: string,
    extra: { step?: string; idleMs?: number; chunk?: string } = {},
  ) => {
    try {
      deps.onProgress?.({ phase, line, elapsedMs: elapsed(), ...extra })
    } catch {
      // A UI callback must never break the commit.
    }
  }
  const cancelledResult = () => {
    emit("cancelled", "✗ Коммит отменён.", { step: watchStep })
    return { ok: false as const, message: "Commit cancelled." }
  }
  const git = (args: string[], step: string, stream = false) =>
    run(args, root, {
      signal: deps.signal,
      onOutput: (chunk) => {
        lastOutput = Date.now()
        if (stream) emit("output", chunk, { step, chunk })
      },
    })

  // The user must see that something is happening even while git is silent
  // (a hook compiling tests produces no output for minutes).
  const stallMs = deps.stallMs ?? DEFAULT_STALL_MS
  let watchStep = "prepare"
  const stallTimer = setInterval(() => {
    const idle = Date.now() - lastOutput
    if (idle < stallMs) return
    const seconds = Math.max(1, Math.round(idle / 1000))
    emit("stall", `⚠ ${watchStep}: нет вывода ${seconds}с — процесс продолжает работать.`, {
      step: watchStep,
      idleMs: idle,
    })
    // Re-arm: one warning per stall window, not one per tick.
    lastOutput = Date.now()
  }, Math.min(5_000, Math.max(100, Math.floor(stallMs / 2))))
  stallTimer.unref?.()

  try {
    emit("start", "→ Проверяю рабочее дерево…", { step: "prepare" })

    // A conflict marker is not a change to commit: `git add -A` would mark the
    // unresolved file as resolved and bake `<<<<<<<` into history.
    const unmerged = await git(["diff", "--name-only", "--diff-filter=U"], "prepare")
    if (deps.signal?.aborted) return cancelledResult()
    if (unmerged.code === 0 && unmerged.out.trim()) {
      const message = `Unresolved merge conflicts — resolve them first: ${unmerged.out.trim().split("\n").join(", ")}`
      emit("error", `✗ ${message}`, { step: "prepare" })
      return { ok: false, message }
    }
    // Remember what the human had already staged, so a sensitive-file refusal
    // unstages only what this click added.
    const before = await git(["diff", "--cached", "--name-only", "-z"], "prepare")
    const preStaged = new Set(before.out.split("\0").filter(Boolean))

    emit("stage", "→ Индексирую изменения (git add -A)…", { step: "stage" })
    const add = await git(["add", "-A"], "stage")
    if (deps.signal?.aborted) return cancelledResult()
    if (add.code !== 0) {
      const message = failure("git add", add)
      emit("error", `✗ ${message}`, { step: "stage" })
      return { ok: false, message }
    }

    const staged = await git(["diff", "--cached", "--name-only", "-z"], "stage")
    if (deps.signal?.aborted) return cancelledResult()
    if (staged.code !== 0) {
      const message = failure("git diff", staged)
      emit("error", `✗ ${message}`, { step: "stage" })
      return { ok: false, message }
    }
    const files = staged.out.split("\0").filter(Boolean)
    if (files.length === 0) {
      const message = "Nothing to commit — the working tree is already clean."
      emit("done", "✓ Нечего коммитить — рабочее дерево уже чистое.", { step: "stage" })
      return { ok: true, clean: true, message }
    }
    emit("stage", `→ Файлов к коммиту: ${files.length}`, { step: "stage" })

    const blocked = files.filter(isSensitivePath)
    if (blocked.length > 0) {
      // Remove exactly what this click staged; the human's own `git add` stays.
      const addedByThisClick = files.filter((file) => !preStaged.has(file))
      if (addedByThisClick.length > 0) await git(["reset", "--", ...addedByThisClick], "stage")
      const message = `Refusing to commit sensitive files: ${blocked.join(", ")}. Nothing was committed${
        addedByThisClick.length > 0 ? "; the files this click staged were unstaged" : ""
      }.`
      emit("error", "✗ Обнаружены чувствительные файлы — коммит отменён.", { step: "stage" })
      return { ok: false, message }
    }

    let message = ""
    let fallback = false
    let generationError = ""
    watchStep = "generate"
    lastOutput = Date.now()
    emit("generate", "→ Генерирую сообщение коммита…", { step: "generate" })
    try {
      message = (await (deps.generate?.(root) ?? defaultGenerate(root))).trim()
      if (isLowQuality(message, files.length)) {
        generationError = `low-information message: ${message.split("\n")[0] ?? message}`
        message = ""
      }
    } catch (error) {
      generationError = error instanceof Error ? error.message : String(error)
      message = ""
    }
    if (!message) {
      fallback = true
      message = await stagedMessage(root, files)
      log.warn("using a diff-derived commit message", { error: generationError, files: files.length })
      emit("generate", "→ Модель не дала пригодного сообщения — описываю изменение по diff.", { step: "generate" })
    }

    if (deps.signal?.aborted) return cancelledResult()

    watchStep = "commit"
    lastOutput = Date.now()
    emit("commit", "→ Запускаю git commit… (pre-commit хуки могут занять время)", { step: "commit" })
    const commit = await run(["commit", "-m", message], root, {
      signal: deps.signal,
      onOutput: (chunk) => {
        lastOutput = Date.now()
        emit("output", chunk, { step: "commit", chunk })
      },
    })
    if (commit.code !== 0) {
      if (deps.signal?.aborted) return cancelledResult()
      const text = failure("git commit", commit)
      emit("error", `✗ ${text}`, { step: "commit" })
      return { ok: false, message: text }
    }

    const sha = await run(["rev-parse", "--short", "HEAD"], root)
    const subject = message.split("\n")[0] ?? message
    const short = sha.code === 0 ? sha.out.trim() : ""
    const note = fallback
      ? " The model did not return a usable message; the subject and body are a diff-derived summary."
      : ""
    const seconds = Math.max(1, Math.round(elapsed() / 1000))
    emit("done", `✓ Закоммичено${short ? ` ${short}` : ""} — ${subject} · ${files.length} файл${files.length === 1 ? "" : "ов"} · ${seconds}с`, {
      step: "commit",
    })
    return {
      ok: true,
      sha: short,
      subject,
      files: files.length,
      ...(fallback ? { fallback: true } : {}),
      message: short
        ? `Committed ${short} — ${subject} (${files.length} file${files.length === 1 ? "" : "s"}).${note}`
        : `Committed — ${subject} (${files.length} file${files.length === 1 ? "" : "s"}).${note}`,
    }
  } finally {
    clearInterval(stallTimer)
  }
}
