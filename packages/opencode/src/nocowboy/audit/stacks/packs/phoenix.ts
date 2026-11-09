/**
 * Phoenix StackPack — LiveView authorization, Ecto N+1 and migrations.
 *
 * Phoenix is an OTP application with a long-lived LiveView process per socket,
 * an Ecto boundary the web layer must not bypass per row, and migrations the
 * deploy must be able to reverse. The three rules here are the deterministic
 * core of those boundaries; supervision, channels, releases and secrets stay in
 * the semantic recipe because they need the whole application context.
 */

import { argumentCount, lineAt, lineText, patternCalls, splitTopLevel, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/phoenix.json"

const VERSION = "1.0.0"

const LIVEVIEW = /use\s+(?:Phoenix\.LiveView\b|[A-Z]\w*Web\s*,\s*:live_view\b)/
const AUTH =
  /\b(?:current_user|current_scope|on_mount|ensure_authenticated|require_authenticated|require_authenticated_user|authorize|authorized\?|AuthPlug|LiveAuth|guardian|phx\.gen\.auth)\b/
const PRIVILEGED = /^(?:admin|dashboard|settings|accounts?|billing|moderation)(?:_|\.|$)/
const ENUM_CALL = /Enum\.(?:flat_map|map|each|filter|reduce)\s*\(/g
const QUERY =
  /\bRepo\.(?:all|one|one!|get|get!|get_by|get_by!|preload|preload!|aggregate|aggregate!)\s*\(/
const FOR_HEAD = /\bfor\s+[^\n]*<-/g
const DO_TOKEN = /\bdo(:)?(?![\w])/g
const MIGRATION_PATH = /(?:^|\/)priv\/repo\/migrations\/.+\.exs$/
const MIGRATION = /use\s+Ecto\.Migration\b/
const EXECUTE = /execute\s*\(/g

function isElixir(path: string): boolean {
  return /\.exs?$/.test(path)
}

function isLiveView(path: string): boolean {
  return /(?:^|\/)lib\/[^/]+_web\/live\/.+\.ex$/.test(path)
}

/** A LiveView under a privileged scope (admin, dashboard, billing, ...). */
function isPrivileged(path: string): boolean {
  return path
    .split("/")
    .some((segment) => PRIVILEGED.test(segment.toLowerCase()))
}

function ident(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_]/.test(char)
}

function skipQuoted(source: string, start: number): number {
  const quote = source[start]
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index]
    if (char === "\\") {
      index++
      continue
    }
    if (char === quote) return index
  }
  return source.length - 1
}

/** Body of the `do ... end` block that starts at `doIndex`, strings skipped. */
function doBody(source: string, doIndex: number): string | undefined {
  let depth = 1
  for (let index = doIndex + 2; index < source.length; index++) {
    const char = source[index]
    if (char === '"' || char === "'") {
      const triple = source.slice(index, index + 3) === char.repeat(3)
      if (triple) {
        const close = source.indexOf(char.repeat(3), index + 3)
        index = close === -1 ? source.length : close + 2
        continue
      }
      index = skipQuoted(source, index)
      continue
    }
    if (ident(source[index - 1])) continue
    if (source.startsWith("end", index) && !ident(source[index + 3])) {
      depth--
      if (depth === 0) return source.slice(doIndex + 2, index)
      index += 2
      continue
    }
    if (source.startsWith("fn", index) && !ident(source[index + 2])) {
      depth++
      index += 1
      continue
    }
    if (source.startsWith("do", index) && !ident(source[index + 2]) && source[index + 2] !== ":") {
      depth++
      index += 1
    }
  }
  return undefined
}

/** A privileged LiveView whose mount never checks who is opening the socket. */
function liveViewNoAuth(source: string): StackRuleMatch[] {
  if (!LIVEVIEW.test(source) || AUTH.test(source)) return []
  const mount = /def\s+mount\s*\(/.exec(source)
  if (!mount) return []
  return [{ line: lineAt(source, mount.index), evidence: lineText(source, mount.index) }]
}

/**
 * Body of the `do` that starts a comprehension: the `do ... end` block, or the
 * rest of the line after a `do:` keyword (which may sit on the next line).
 */
function comprehensionBody(source: string, from: number): { body: string; index: number } | undefined {
  const token = new RegExp(DO_TOKEN.source, "g")
  token.lastIndex = from
  const match = token.exec(source)
  if (!match) return undefined
  if (match[1]) {
    const start = match.index + match[0].length
    const end = source.indexOf("\n", start)
    return { body: source.slice(start, end === -1 ? source.length : end), index: match.index }
  }
  const body = doBody(source, match.index)
  return body === undefined ? undefined : { body, index: match.index }
}

/** A query per element: `Enum.map/filter/each/reduce` or a `for` comprehension. */
function ectoNPlusOne(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  for (const call of patternCalls(source, ENUM_CALL)) {
    const callee = source.slice(call.start, call.open)
    const perElement = splitTopLevel(call.args).slice(callee.includes("reduce") ? 2 : 1).join(",")
    if (QUERY.test(perElement)) out.push({ line: call.line, evidence: lineText(source, call.start) })
  }
  const head = new RegExp(FOR_HEAD.source, "g")
  let comprehension: RegExpExecArray | null
  while ((comprehension = head.exec(source)) !== null) {
    const body = comprehensionBody(source, comprehension.index + comprehension[0].length)
    if (body === undefined || !QUERY.test(body.body)) continue
    out.push({ line: lineAt(source, comprehension.index), evidence: lineText(source, comprehension.index) })
  }
  return out
}

/** `up/0` without `down/0`, or a one-argument `execute/1` inside `change/0`. */
function migrationNoRollback(source: string): StackRuleMatch[] {
  if (!MIGRATION.test(source) || /\bdef\s+down\b/.test(source)) return []
  const up = /\bdef\s+up\b/.exec(source)
  if (up) return [{ line: lineAt(source, up.index), evidence: lineText(source, up.index) }]
  if (!/\bdef\s+change\b/.test(source)) return []
  const irreversible = patternCalls(source, EXECUTE).find((call) => argumentCount(call.args) < 2)
  if (!irreversible) return []
  return [{ line: irreversible.line, evidence: lineText(source, irreversible.start) }]
}

const RULES: StackRule[] = [
  {
    id: "liveview-no-auth",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "privileged Phoenix LiveView modules",
    message: "A privileged LiveView mounts without checking the current user or scope",
    match: whenPath(
      (path) => isLiveView(path) && isPrivileged(path),
      (file) => liveViewNoAuth(file.source),
    ),
    examples: FIXTURES.examples["liveview-no-auth"],
    rationale:
      "A LiveView socket is a long-lived process any visitor can open; a privileged module whose mount never resolves `current_user`/`current_scope` (or an auth `on_mount` hook) renders and mutates data for whoever reaches it.",
    fix: "Resolve the current scope in `mount/3` (or an `on_mount` auth hook) and redirect or halt when it is missing.",
    source: "Phoenix LiveView documentation: security and on_mount hooks",
  },
  {
    id: "ecto-n-plus-one",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Ecto queries inside an enumeration or comprehension",
    message: "An Ecto query runs once per element, producing an N+1 query pattern",
    match: whenPath(isElixir, (file) => ectoNPlusOne(file.source)),
    examples: FIXTURES.examples["ecto-n-plus-one"],
    rationale:
      "A `Repo` call inside `Enum.map/filter/each` or a `for` body executes once per row; the fix is one set-based query or `Repo.preload/2` over the collection.",
    fix: "Load the association with `Repo.preload/2` (or a join) for the whole collection instead of querying per element.",
    source: "Ecto documentation: preloads and associations",
  },
  {
    id: "migration-no-rollback",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Ecto migrations",
    message: "An Ecto migration cannot be rolled back: it has no `down/0` and its `change/0` is irreversible",
    match: whenPath(
      (path) => MIGRATION_PATH.test(path),
      (file) => migrationNoRollback(file.source),
    ),
    examples: FIXTURES.examples["migration-no-rollback"],
    rationale:
      "Ecto derives the rollback from `change/0`; a one-argument `execute/1` (or an `up/0` with no `down/0`) raises when the deploy must reverse the migration.",
    fix: "Keep `change/0` reversible (`create`/`alter`/`add`), or pair every irreversible step with `down/0`.",
    source: "Ecto documentation: reversible migrations",
  },
]

export const PHOENIX_PACK: StackPack = {
  id: "phoenix",
  title: "Phoenix",
  language: "elixir",
  frameworks: ["phoenix"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: [],
    configFiles: ["mix.exs"],
    conventions: ["(?:^|/)lib/[^/]+_web/", "(?:^|/)config/runtime\\.exs$"],
  },
  rules: RULES,
  semantic: {
    focus: [
      "LiveView authorization: mount and on_mount for privileged scopes",
      "Ecto N+1: queries inside enumerations and comprehensions",
      "migrations: reversible change/up/down",
      "OTP supervision, channels, runtime.exs secrets and releases",
    ],
    idioms: [
      "a LiveView is a stateful process per socket; assigns are per-socket state",
      "Ecto derives rollback from `change/0`; `execute/1` needs an explicit `down/0`",
      "`Repo.preload/2` over the collection avoids a query per row",
    ],
    contextRecipe: [
      "the LiveView module, its mount and on_mount hooks",
      "the Ecto context and the queries it builds",
      "priv/repo/migrations and the schema they change",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Phoenix documentation: LiveView, Ecto and migrations",
  version: VERSION,
}
