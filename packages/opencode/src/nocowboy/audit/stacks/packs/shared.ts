/**
 * Shared matcher primitives for the Python/Go/Rust StackPacks.
 *
 * The language packs already own token-level helpers; these functions add the
 * cross-framework checks two packs genuinely share (a Go router's middleware
 * order is the same defect in Gin, Echo and Fiber; a Rust handler's `.unwrap()`
 * is the same defect in Axum and Actix). A pack still declares its own rules,
 * fixtures and corpus — nothing here registers a rule on its own.
 *
 * Path predicates are deliberately narrow: a Go `_test.go` file may create a
 * request without a context and a Rust test module may unwrap freely, so those
 * files are outside the rule's scope rather than suppressed after the fact.
 *
 * Pure: source text in, matches out.
 */

import { findBalanced, matchAt, matchRegex, scanRegex } from "../../languages/matcher"
import { blockBodies, lineAt, lineText } from "../match"
import type { StackRuleMatch } from "../types"

/** Python source the framework packs read. */
export function isPython(path: string): boolean {
  return path.endsWith(".py") || path.endsWith(".pyi")
}

/** Go production source: tests create requests and servers without a lifecycle. */
export function isGoSource(path: string): boolean {
  return path.endsWith(".go") && !path.endsWith("_test.go")
}

/** Rust source under a crate's `src/` tree; `build.rs` and `tests/` are excluded. */
export function isRustSource(path: string): boolean {
  return /(?:^|\/)src\/.+\.rs$/.test(path)
}

const GO_CORS_WILDCARD = /AllowAllOrigins\s*:\s*true|AllowOrigins\s*:\s*(?:\[\]string\s*\{\s*)?"\*"/g

/**
 * A wildcard CORS origin combined with credentials. The middleware reflects the
 * caller's `Origin`, so any site can make an authenticated cross-site request.
 */
export function corsWildcardCredentials(source: string): StackRuleMatch[] {
  if (!/AllowCredentials\s*:\s*true/.test(source)) return []
  return matchRegex(source, GO_CORS_WILDCARD)
}

const GO_BINDING_DISCARDED =
  /\b_\s*=\s*(?:c|ctx)\s*\.\s*(?:ShouldBind(?:JSON|Query|Uri|BodyWith)?|Bind(?:JSON|Query|Uri)?|BodyParser)\s*\(/g

/** A binding/validation result assigned to the blank identifier. */
export function bindingErrorDiscarded(source: string): StackRuleMatch[] {
  return matchRegex(source, GO_BINDING_DISCARDED)
}

/** Route registrations, with the router receiver that owns them. */
const GO_ROUTE = /\b([A-Za-z_]\w*)\s*\.\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Get|Post|Put|Patch|Delete|Head|Options|Handle|Add|Any)\s*\(/g
const GO_USE = /\b([A-Za-z_]\w*)\s*\.\s*Use\s*\(/g

/**
 * Middleware registered on a router after that same router already has routes.
 * A group variable that gets its middleware before its own routes is not a
 * finding, which is why the receiver has to match.
 */
export function middlewareAfterRoute(source: string): StackRuleMatch[] {
  const firstRoute = new Map<string, number>()
  for (const route of scanRegex(source, GO_ROUTE)) {
    const receiver = /^[A-Za-z_]\w*/.exec(route.text)?.[0]
    if (receiver && !firstRoute.has(receiver)) firstRoute.set(receiver, route.index)
  }
  const matches: StackRuleMatch[] = []
  for (const use of scanRegex(source, GO_USE)) {
    const receiver = /^[A-Za-z_]\w*/.exec(use.text)?.[0]
    const routeIndex = receiver ? firstRoute.get(receiver) : undefined
    if (routeIndex === undefined || use.index < routeIndex) continue
    matches.push(matchAt(source, use.index))
  }
  return matches
}

/** `http.Server` composite literal with no read/write/idle timeout. */
export function serverLiteralWithoutTimeouts(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const literal of scanRegex(source, /&?\s*http\.Server\s*\{/g)) {
    const open = literal.index + literal.text.length - 1
    const close = findBalanced(source, open, "{", "}")
    if (close === -1) continue
    const body = source.slice(open, close + 1)
    if (/\b(?:ReadHeaderTimeout|ReadTimeout|WriteTimeout|IdleTimeout)\s*:/.test(body)) continue
    matches.push(matchAt(source, literal.index, (snippet) => `${snippet} sets no read/write/idle timeout`))
  }
  return matches
}

/** `.unwrap()`/`.expect()` on a `Result`/`Option`, which panics on the error branch. */
export function unwrapPanic(source: string): StackRuleMatch[] {
  return matchRegex(source, /\.\s*(?:unwrap\s*\(\s*\)|expect\s*\()/g)
}

const RUST_BLOCKING = /\b(?:std::thread::sleep|std::fs::\w+|futures::executor::block_on)\s*\(/g

/** A blocking call inside a file that defines an async function. */
export function blockingInAsync(source: string): StackRuleMatch[] {
  if (!/\basync\s+fn\b/.test(source)) return []
  return matchRegex(source, RUST_BLOCKING).filter(
    (match) => !/\b(?:spawn_blocking|block_in_place|web::block)\b/.test(match.evidence),
  )
}

/**
 * Calls that block the thread they run on. In a GUI they pin the frame loop —
 * the window stops repainting and the platform reports the app as hung — and in
 * an async runtime they pin a worker instead.
 *
 * Every entry is a call, not a type: naming `std::process::Command` or
 * `std::net::TcpStream` in a signature blocks nothing, so only the forms that
 * actually wait (`Command::new(..).output()`, `TcpStream::connect`) are here.
 */
const UI_BLOCKING_CALL =
  /\b(?:std::thread::sleep|std::fs::(?:read|write|read_to_string|read_dir|copy|rename|remove_\w+|create_dir\w*|metadata)\s*\(|std::net::TcpStream::connect\s*\(|std::process::Command::new\s*\([^;\n]*\)\s*\.\s*(?:output|status)\s*\(|reqwest::blocking\b)/g

/** Blocking calls inside one balanced block body, mapped back to the file. */
export function blockingInBody(source: string, open: number, body: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const call of scanRegex(body, UI_BLOCKING_CALL)) {
    const index = open + 1 + call.index
    matches.push({ line: lineAt(source, index), evidence: lineText(source, index) })
  }
  return matches
}

/** Blocking calls inside every block whose header matches `header`. */
export function blockingInBlocks(source: string, header: RegExp): StackRuleMatch[] {
  return blockBodies(source, header).flatMap((block) => blockingInBody(source, block.open, block.body))
}

/** Whether a block is declared as `#[component]`-style, marker within `window` chars before it. */
export function markedBlock(source: string, start: number, marker: RegExp, window = 240): boolean {
  return marker.test(source.slice(Math.max(0, start - window), start))
}
