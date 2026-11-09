/**
 * Ruby on Rails StackPack.
 *
 * Rails rewards a short controller, so the defects are the shortcuts: iterating
 * records and querying each association again (N+1), a write that takes
 * `params[...]` without strong parameters, and a controller that skips the CSRF
 * check. The N+1 rule resolves the iterator's block variable, so
 * `post.comments.count` inside `posts.each do |post|` is attributed to the loop
 * that produced `post`.
 *
 * Pure: source text in, matches out.
 */

import { matchAt, matchRegexInCode } from "../../languages/matcher"
import { matchingClose } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/rails.json"

const VERSION = "1.0.0"

function isRubySource(path: string): boolean {
  return path.endsWith(".rb") && !/(?:^|\/)(?:spec|test)\//.test(path)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function indentationOf(line: string): number {
  return /^\s*/.exec(line)?.[0].length ?? 0
}

function endOfLine(source: string, from: number): number {
  const at = source.indexOf("\n", from)
  return at === -1 ? source.length : at
}

interface RubyLoop {
  body: string
  start: number
  variable?: string
}

const BRACE_ITERATOR = /\.(?:each|map|collect|find_each|find_in_batches)\b(?:(?!\bdo\b)[^\n])*?\{/g
const DO_ITERATOR = /\.(?:each|map|collect|find_each|find_in_batches)\b[^\n]*?\bdo\b\s*(?:\|([^|]*)\|)?/g

/** `variable` from `|post|` / `|post, index|`, or undefined for a bare block. */
function blockVariable(source: string, start: number): string | undefined {
  const list = /^\s*\|([^|]*)\|/.exec(source.slice(start, start + 120))?.[1]
  return list?.split(",")[0]?.trim() || undefined
}

/** The `do` form captures the block parameters in its own match. */
function doVariable(match: RegExpExecArray): string | undefined {
  return match[1]?.split(",")[0]?.trim() || undefined
}

/** Iterator blocks with a balanced body, for both `{ }` and `do … end`. */
function rubyLoopBlocks(source: string): RubyLoop[] {
  const out: RubyLoop[] = []
  const brace = new RegExp(BRACE_ITERATOR.source, "g")
  let match: RegExpExecArray | null
  while ((match = brace.exec(source)) !== null) {
    const open = match.index + match[0].length - 1
    const close = matchingClose(source, open)
    if (close === -1) continue
    const start = open + 1
    out.push({ body: source.slice(start, close), start, variable: blockVariable(source, start) })
  }
  const doBlock = new RegExp(DO_ITERATOR.source, "g")
  while ((match = doBlock.exec(source)) !== null) {
    const start = match.index + match[0].length
    const lineEnd = endOfLine(source, start)
    const close = /\bend\b/.exec(source.slice(start, lineEnd))
    if (close) {
      out.push({ body: source.slice(start, start + close.index), start, variable: doVariable(match) })
      continue
    }
    const lineStart = source.lastIndexOf("\n", match.index - 1) + 1
    const indent = indentationOf(source.slice(lineStart, match.index))
    let cursor = lineEnd
    let closeIndex = source.length
    while (cursor < source.length) {
      const nextStart = cursor + 1
      const nextEnd = endOfLine(source, nextStart)
      const line = source.slice(nextStart, nextEnd)
      if (/^\s*end\b/.test(line) && indentationOf(line) <= indent) {
        closeIndex = nextStart
        break
      }
      cursor = nextEnd
    }
    out.push({ body: source.slice(start, closeIndex), start, variable: doVariable(match) })
  }
  return out
}

const ASSOCIATION_QUERY = "(?:where|find_by|each|map|collect|pluck|count|size|length|order|first|last|exists\\?)"

/** An iterator that queries each row's association unless the load is eager. */
function nPlusOne(source: string): StackRuleMatch[] {
  if (/\b(?:includes|preload|eager_load)\s*\(/.test(source)) return []
  const out: StackRuleMatch[] = []
  for (const block of rubyLoopBlocks(source)) {
    if (!block.variable) continue
    const pattern = new RegExp(`\\b${escapeRegExp(block.variable)}\\.(\\w+)\\.${ASSOCIATION_QUERY}\\b`, "g")
    let match: RegExpExecArray | null
    while ((match = pattern.exec(block.body)) !== null) {
      out.push(matchAt(source, block.start + match.index))
    }
  }
  return out
}

const UNPERMITTED_PARAMS =
  /(?:\.|::)\s*(?:create|update|update_attributes|new)\s*\(\s*params\s*\[|\bparams\s*\.\s*permit!/g

const CSRF_SKIP = /\bskip_before_action\s+:verify_authenticity_token\b/g

const RULES: StackRule[] = [
  {
    id: "n-plus-one",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Rails controller or model iterating an association inside a loop",
    message: "A loop reads an association from each record, issuing one query per record",
    match: whenRuby(nPlusOne),
    examples: FIXTURES.examples["n-plus-one"],
    rationale:
      "ActiveRecord loads an association the first time it is read. Iterating N parents and reading a child association per parent is N+1 queries; `includes` collapses it into two.",
    fix: "Eager-load the association on the relation (`Post.includes(:comments)`) or use `preload`/`eager_load`.",
    source: "Rails documentation: Active Record associations and eager loading",
  },
  {
    id: "strong-params",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Rails controller action",
    message: "A model write receives raw `params` instead of permitted parameters",
    match: whenRuby((source) => matchRegexInCode(source, UNPERMITTED_PARAMS)),
    examples: FIXTURES.examples["strong-params"],
    rationale:
      "Rails only protects mass assignment when the controller calls `require(...).permit(...)`; `params[:user]` passes every submitted attribute, including one the form never rendered.",
    fix: "Build the attribute hash with `params.require(:user).permit(:name, :email)`.",
    source: "Rails documentation: Action Controller strong parameters",
  },
  {
    id: "csrf-skip",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Rails controller skipping the authenticity check",
    message: "A controller skips `verify_authenticity_token`",
    match: whenRuby((source) => matchRegexInCode(source, CSRF_SKIP)),
    examples: FIXTURES.examples["csrf-skip"],
    rationale:
      "The authenticity token is what stops another site from submitting a state-changing request with the user's cookies. Skipping it removes the only CSRF defense on those actions.",
    fix: "Remove the skip and send the authenticity token from the form; for an API, authenticate with a token instead of cookies.",
    source: "Rails documentation: ActionController::RequestForgeryProtection",
  },
]

function whenRuby(body: (source: string) => StackRuleMatch[]): StackRule["match"] {
  return (file) => (isRubySource(file.path) ? body(file.source) : [])
}

export const RAILS_PACK: StackPack = {
  id: "rails",
  title: "Ruby on Rails",
  language: "ruby",
  frameworks: ["rails"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["rails"],
    configFiles: ["config/application.rb"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "ActiveRecord access: associations inside loops and missing eager loading",
      "strong parameters: `permit`, `require` and raw `params` reaching a write",
      "CSRF: `skip_before_action` and `protect_from_forgery` strategy",
      "callbacks and jobs: side effects, retries and transaction scope",
    ],
    idioms: [
      "`includes` must be on the relation that is iterated",
      "strong parameters are the only mass-assignment boundary",
      "a `skip_before_action` applies to the actions named in `only`/`except`",
    ],
    contextRecipe: [
      "the controller action and its parameter handling",
      "the model and its associations",
      "the view or serializer that iterates the relation",
      "the job or callback that writes from it",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Rails documentation: Active Record associations, strong parameters, request forgery protection",
  version: VERSION,
}
