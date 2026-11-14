/**
 * AST matchers for unsafe patterns and resource leaks.
 *
 * Each rule is a separate matcher over the TypeScript syntax tree. Matchers
 * emit the unified `AuditFinding` contract; the ratchet (`scripts/quality-ratchet.ts`)
 * counts them per rule against a baseline, so the class can only shrink.
 *
 * The rules are deliberately syntactic: they need no type checker, so the
 * ratchet stays fast enough for a pre-commit hook. A syntactic match is a
 * confirmed occurrence of the pattern, not a proof that the program is broken —
 * that is why every rule is a reviewed baseline rather than a hard error.
 *
 * Reference class: the orphan MCP proxy (`mcp/lifecycle.ts`) lived for 1d10h
 * because `spawn` had no idle exit. `spawn-without-cleanup` makes that class
 * visible at the call site.
 */

import * as ts from "typescript"
import {
  createFinding,
  type AuditFinding,
  type FindingDetector,
  type FindingSeverity,
} from "../finding"

export const UNSAFE_RULE_IDS = [
  "non-null-assertion",
  "floating-promise",
  "unawaited-async-call",
  "process-exit",
  "raw-child-process",
  "spawn-without-cleanup",
  "listener-without-removal",
  "timer-without-clear",
  "sync-child-unbounded",
] as const

export type UnsafeRuleId = (typeof UNSAFE_RULE_IDS)[number]

export interface UnsafeRuleMeta {
  /** Short id; also the ratchet baseline key. */
  id: UnsafeRuleId
  /** Registry id (`language` is always `typescript`). */
  ruleId: string
  version: string
  severity: FindingSeverity
  detector: FindingDetector
  scope: string
  message: string
}

const SCOPE = "{packages/opencode,packages/core,packages/llm}/src/**/*.ts"

export const UNSAFE_RULES: readonly UnsafeRuleMeta[] = [
  {
    id: "non-null-assertion",
    ruleId: "quality-ratchet/non-null-assertion",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "non-null assertion `!` bypasses the null check",
  },
  {
    id: "floating-promise",
    ruleId: "quality-ratchet/floating-promise",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "promise result is discarded without await/void/catch",
  },
  {
    id: "unawaited-async-call",
    ruleId: "quality-ratchet/unawaited-async-call",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "async function is called without await/void/catch",
  },
  {
    id: "process-exit",
    ruleId: "quality-ratchet/process-exit",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "process.exit outside an entrypoint skips cleanup and flushes",
  },
  {
    id: "raw-child-process",
    ruleId: "quality-ratchet/raw-child-process",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "raw child_process import bypasses the allowed process seam",
  },
  {
    id: "spawn-without-cleanup",
    ruleId: "quality-ratchet/spawn-without-cleanup",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "spawned process is never killed/unref'd or returned to its owner",
  },
  {
    id: "listener-without-removal",
    ruleId: "quality-ratchet/listener-without-removal",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "listener is registered without a matching off/removeListener",
  },
  {
    id: "timer-without-clear",
    ruleId: "quality-ratchet/timer-without-clear",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "timer is created without clearTimeout/clearInterval",
  },
  {
    id: "sync-child-unbounded",
    ruleId: "quality-ratchet/sync-child-unbounded",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "synchronous child process without timeout + killSignal blocks the event loop unbounded",
  },
]

const RULE_BY_ID = new Map(UNSAFE_RULES.map((rule) => [rule.id, rule]))

function rule(id: UnsafeRuleId): UnsafeRuleMeta {
  const meta = RULE_BY_ID.get(id)
  if (!meta) throw new Error(`unsafe rule ${id} is not declared`)
  return meta
}

/** Paths that own the process seam and may import `child_process` directly. */
export const ALLOWED_PROCESS_SEAMS: readonly string[] = [
  "packages/opencode/src/util/process.ts",
  "packages/core/src/cross-spawn-spawner.ts",
]

/** Entrypoints may end the process; library code must return instead. */
export function isEntrypoint(path: string): boolean {
  const normalized = path.replace(/\\/g, "/")
  if (/(^|\/)(bin|cli\/cmd|entrypoints)\//.test(normalized)) return true
  return /(^|\/)(index|main|cli)\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(normalized)
}

/**
 * The process owner: the binary entry (`src/index.ts`, `bin/*`) whose lifetime
 * IS the process lifetime. A `cli/cmd/*` file is a command that runs inside
 * that process, so its listeners still have a later moment to be removed.
 */
export function isProcessEntrypoint(path: string): boolean {
  const normalized = path.replace(/\\/g, "/")
  if (/(^|\/)(bin|entrypoints)\//.test(normalized)) return true
  return /(^|\/)src\/(index|main|cli)\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(normalized)
}

export function isAllowedProcessSeam(path: string): boolean {
  const normalized = path.replace(/\\/g, "/")
  return ALLOWED_PROCESS_SEAMS.some((seam) => normalized === seam || normalized.endsWith(`/${seam}`))
}

interface Scan {
  path: string
  file: ts.SourceFile
  findings: AuditFinding[]
  occurrences: Map<string, number>
}

function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node)
  ts.forEachChild(node, (child) => visit(child, callback))
}

function lineOf(file: ts.SourceFile, node: ts.Node): number {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
}

function snippet(file: ts.SourceFile, node: ts.Node): string {
  return (node.getText(file).split("\n")[0] ?? "").trim().slice(0, 160)
}

function emit(scan: Scan, ruleId: UnsafeRuleId, node: ts.Node, detail?: string): void {
  const meta = rule(ruleId)
  const line = lineOf(scan.file, node)
  const scope = enclosingSymbol(node)
  const key = `${ruleId}\u0000${scope}`
  const index = scan.occurrences.get(key) ?? 0
  scan.occurrences.set(key, index + 1)
  const symbol = index === 0 ? scope : `${scope}#${index + 1}`
  const text = snippet(scan.file, node)
  scan.findings.push(
    createFinding({
      language: "typescript",
      ruleId: meta.ruleId,
      ruleVersion: meta.version,
      severity: meta.severity,
      confidence: "confirmed",
      detector: meta.detector,
      path: scan.path,
      line,
      evidence: [`${scan.path}:${line} ${text}`],
      repro: "bun scripts/quality-ratchet.ts",
      message: detail ? `${meta.message}: ${detail}` : meta.message,
      symbol,
    }),
  )
}

function enclosingSymbol(node: ts.Node): string {
  let current: ts.Node | undefined = node.parent
  while (current) {
    if (ts.isFunctionDeclaration(current) && current.name) return current.name.text
    if (ts.isMethodDeclaration(current) && ts.isIdentifier(current.name)) {
      const owner = classOwner(current)
      return owner ? `${owner}.${current.name.text}` : current.name.text
    }
    if (ts.isConstructorDeclaration(current)) {
      const owner = classOwner(current)
      return owner ? `${owner}.constructor` : "constructor"
    }
    if (ts.isGetAccessorDeclaration(current) && ts.isIdentifier(current.name)) {
      const owner = classOwner(current)
      return owner ? `${owner}.${current.name.text}` : current.name.text
    }
    if (ts.isSetAccessorDeclaration(current) && ts.isIdentifier(current.name)) {
      const owner = classOwner(current)
      return owner ? `${owner}.${current.name.text}` : current.name.text
    }
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) return current.name.text
    if (ts.isSourceFile(current)) return ""
    current = current.parent
  }
  return ""
}

function classOwner(node: ts.Node): string | undefined {
  let current: ts.Node | undefined = node.parent
  while (current) {
    if (ts.isClassDeclaration(current) && current.name) return current.name.text
    if (ts.isSourceFile(current)) return undefined
    current = current.parent
  }
  return undefined
}

function unwrap(node: ts.Node): ts.Expression {
  let current: ts.Node = node
  for (;;) {
    if (ts.isParenthesizedExpression(current)) current = current.expression
    else if (ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression
    } else return current as ts.Expression
  }
}

function isAsyncFunction(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false
  return ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false
}

function isPromiseType(type: ts.TypeNode | undefined): boolean {
  if (!type) return false
  if (!ts.isTypeReferenceNode(type)) return false
  const name = ts.isIdentifier(type.typeName) ? type.typeName.text : type.typeName.getText()
  return name === "Promise" || name === "PromiseLike"
}

function collectAsyncNames(file: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  visit(file, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      if (isAsyncFunction(node) || isPromiseType(node.type)) names.add(node.name.text)
      return
    }
    if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
      if (isAsyncFunction(node) || isPromiseType(node.type)) names.add(node.name.text)
      return
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const initializer = node.initializer
      const asyncInitializer =
        initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) && isAsyncFunction(initializer)
      if (asyncInitializer || isPromiseType(node.type)) names.add(node.name.text)
    }
  })
  return names
}

function calleeName(call: ts.CallExpression): string | undefined {
  const expression = unwrap(call.expression)
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  return undefined
}

function hasRejectionHandler(call: ts.CallExpression): boolean {
  const expression = unwrap(call.expression)
  if (!ts.isPropertyAccessExpression(expression)) return false
  if (expression.name.text === "catch") return true
  if (expression.name.text === "then" && call.arguments.length >= 2) return true
  return false
}

function isAsyncIife(call: ts.CallExpression): boolean {
  const expression = unwrap(call.expression)
  return (
    (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) && isAsyncFunction(expression)
  )
}

function isKnownPromiseCall(call: ts.CallExpression): boolean {
  const expression = unwrap(call.expression)
  if (ts.isIdentifier(expression)) return expression.text === "fetch"
  if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)) return false
  const owner = expression.expression.text
  if (owner === "Promise") return ["all", "any", "race", "allSettled", "resolve", "reject"].includes(expression.name.text)
  if (owner === "Bun") return expression.name.text === "sleep"
  return false
}

function isProcessExit(call: ts.CallExpression): boolean {
  const expression = call.expression
  if (ts.isPropertyAccessExpression(expression)) {
    return ts.isIdentifier(expression.expression) && expression.expression.text === "process" && expression.name.text === "exit"
  }
  if (ts.isElementAccessExpression(expression)) {
    const argument = expression.argumentExpression
    return (
      ts.isIdentifier(expression.expression) &&
      expression.expression.text === "process" &&
      argument !== undefined &&
      ts.isStringLiteralLike(argument) &&
      argument.text === "exit"
    )
  }
  return false
}

function moduleSpecifier(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) return node.moduleSpecifier.text
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    const expression = node.moduleReference.expression
    if (ts.isStringLiteral(expression)) return expression.text
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const [argument] = node.arguments
    if (argument && ts.isStringLiteral(argument)) return argument.text
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require") {
    const [argument] = node.arguments
    if (argument && ts.isStringLiteral(argument)) return argument.text
  }
  return undefined
}

function isChildProcessModule(specifier: string | undefined): boolean {
  return specifier === "child_process" || specifier === "node:child_process"
}

/** A type-only import does not create a raw runtime dependency. */
function isTypeOnlyImport(node: ts.Node): boolean {
  if (!ts.isImportDeclaration(node)) return false
  const clause = node.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  const bindings = clause.namedBindings
  if (!bindings || !ts.isNamedImports(bindings)) return false
  return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly)
}

function isFunctionScope(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  )
}

function scopeOf(node: ts.Node): ts.Node {
  let current: ts.Node | undefined = node.parent
  while (current) {
    if (isFunctionScope(current) || ts.isSourceFile(current)) return current
    current = current.parent
  }
  return node.getSourceFile()
}

function isSpawnCall(call: ts.CallExpression): boolean {
  const expression = unwrap(call.expression)
  if (ts.isIdentifier(expression)) return expression.text === "spawn"
  if (!ts.isPropertyAccessExpression(expression)) return false
  if (expression.name.text !== "spawn") return false
  return (
    ts.isIdentifier(expression.expression) &&
    ["Process", "Bun", "child_process"].includes(expression.expression.text)
  )
}

interface Handle {
  name?: string
  returned: boolean
}

function handleOf(call: ts.CallExpression, file: ts.SourceFile): Handle {
  let node: ts.Node = call
  let parent = node.parent
  while (
    parent &&
    (ts.isParenthesizedExpression(parent) ||
      ts.isAwaitExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      // `const watcher = enabled ? Bun.spawn(...) : undefined` stores the
      // handle as `watcher`; without this branch the detector reports the
      // result as unstored and ignores the `watcher?.kill()` that follows.
      (ts.isConditionalExpression(parent) && (parent.whenTrue === node || parent.whenFalse === node)))
  ) {
    node = parent
    parent = parent.parent
  }
  if (ts.isReturnStatement(parent)) return { returned: true }
  if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
    return { name: parent.name.text, returned: false }
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === node
  ) {
    return { name: parent.left.getText(file), returned: false }
  }
  return { returned: false }
}

const PROCESS_CLEANUP = new Set(["kill", "unref", "disconnect", "destroy"])

function hasProcessCleanup(scope: ts.Node, file: ts.SourceFile, handle: string): boolean {
  let found = false
  visit(scope, (node) => {
    if (found) return
    if (
      ts.isPropertyAccessExpression(node) &&
      PROCESS_CLEANUP.has(node.name.text) &&
      node.expression.getText(file) === handle
    ) {
      found = true
      return
    }
    // `await child.exited` is ownership: under ADR-013 the supervisor must not
    // kill the product, it waits for it to finish. Reading `.exited` without
    // awaiting it is not a cleanup — that is a floating promise, not a wait.
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "exited" &&
      node.expression.getText(file) === handle &&
      node.parent !== undefined &&
      ts.isAwaitExpression(node.parent)
    ) {
      found = true
      return
    }
    if (ts.isReturnStatement(node) && node.expression && node.expression.getText(file) === handle) found = true
  })
  return found
}

const REGISTER_LISTENER = new Map<string, readonly string[]>([
  ["on", ["off", "removeListener", "removeAllListeners"]],
  ["addListener", ["off", "removeListener", "removeAllListeners"]],
  ["prependListener", ["off", "removeListener", "removeAllListeners"]],
  ["addEventListener", ["removeEventListener"]],
])

function hasListenerRemoval(scope: ts.Node, file: ts.SourceFile, emitter: string, removals: readonly string[]): boolean {
  let found = false
  visit(scope, (node) => {
    if (found) return
    if (!ts.isCallExpression(node)) return
    const expression = unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(expression)) return
    if (!removals.includes(expression.name.text)) return
    if (expression.expression.getText(file) === emitter) found = true
  })
  return found
}

function isTimerCall(call: ts.CallExpression): boolean {
  const expression = unwrap(call.expression)
  if (ts.isIdentifier(expression)) return expression.text === "setTimeout" || expression.text === "setInterval"
  if (!ts.isPropertyAccessExpression(expression)) return false
  if (expression.name.text !== "setTimeout" && expression.name.text !== "setInterval") return false
  return (
    ts.isIdentifier(expression.expression) &&
    ["globalThis", "window", "global", "Bun"].includes(expression.expression.text)
  )
}

function hasTimerClear(scope: ts.Node, file: ts.SourceFile, handle: string): boolean {
  let found = false
  visit(scope, (node) => {
    if (found) return
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "unref" &&
      node.expression.getText(file) === handle
    ) {
      found = true
      return
    }
    if (!ts.isCallExpression(node)) return
    if (!ts.isIdentifier(node.expression)) return
    if (node.expression.text !== "clearTimeout" && node.expression.text !== "clearInterval") return
    const [argument] = node.arguments
    if (argument && argument.getText(file) === handle) found = true
  })
  return found
}

function matchNonNullAssertion(scan: Scan): void {
  visit(scan.file, (node) => {
    if (ts.isNonNullExpression(node)) emit(scan, "non-null-assertion", node)
  })
}

function matchFloatingPromise(scan: Scan): void {
  visit(scan.file, (node) => {
    if (!ts.isExpressionStatement(node)) return
    const expression = unwrap(node.expression)
    if (!ts.isCallExpression(expression)) return
    if (hasRejectionHandler(expression)) return
    const callee = unwrap(expression.expression)
    const chained = ts.isPropertyAccessExpression(callee) && (callee.name.text === "then" || callee.name.text === "finally")
    if (!chained && !isKnownPromiseCall(expression) && !isAsyncIife(expression)) return
    emit(scan, "floating-promise", node)
  })
}

function matchUnawaitedAsyncCall(scan: Scan): void {
  const asyncNames = collectAsyncNames(scan.file)
  if (asyncNames.size === 0) return
  visit(scan.file, (node) => {
    if (!ts.isExpressionStatement(node)) return
    const expression = unwrap(node.expression)
    if (!ts.isCallExpression(expression)) return
    if (hasRejectionHandler(expression)) return
    const name = calleeName(expression)
    if (!name || !asyncNames.has(name)) return
    emit(scan, "unawaited-async-call", node)
  })
}

function matchProcessExit(scan: Scan): void {
  if (isEntrypoint(scan.path)) return
  visit(scan.file, (node) => {
    if (ts.isCallExpression(node) && isProcessExit(node)) emit(scan, "process-exit", node)
  })
}

function matchRawChildProcess(scan: Scan): void {
  if (isAllowedProcessSeam(scan.path)) return
  visit(scan.file, (node) => {
    if (!isChildProcessModule(moduleSpecifier(node))) return
    if (isTypeOnlyImport(node)) return
    emit(scan, "raw-child-process", node)
  })
}

function matchSpawnWithoutCleanup(scan: Scan): void {
  if (isAllowedProcessSeam(scan.path)) return
  visit(scan.file, (node) => {
    if (!ts.isCallExpression(node) || !isSpawnCall(node)) return
    const handle = handleOf(node, scan.file)
    if (handle.returned) return
    if (!handle.name) {
      emit(scan, "spawn-without-cleanup", node, "spawn result is not stored")
      return
    }
    const scope = scopeOf(node)
    if (hasProcessCleanup(scope, scan.file, handle.name)) return
    emit(scan, "spawn-without-cleanup", node, `\`${handle.name}\` has no kill/unref/disconnect`)
  })
}

/** Synchronous child-process calls: all of them block the whole event loop. */
const SYNC_CHILD_CALLS = new Set(["spawnSync", "execSync", "execFileSync"])

function isSyncChildCall(call: ts.CallExpression): boolean {
  const expression = unwrap(call.expression)
  if (ts.isIdentifier(expression)) return SYNC_CHILD_CALLS.has(expression.text)
  if (!ts.isPropertyAccessExpression(expression)) return false
  if (!SYNC_CHILD_CALLS.has(expression.name.text)) return false
  return ts.isIdentifier(expression.expression) && ["Bun", "child_process"].includes(expression.expression.text)
}

function objectPropertyNames(options: ts.Node): Set<string> {
  const names = new Set<string>()
  if (!ts.isObjectLiteralExpression(options)) return names
  for (const prop of options.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) names.add(name.text)
    }
  }
  return names
}

function syncChildOptions(call: ts.CallExpression): ts.Node | undefined {
  const args = call.arguments
  const first = args[0]
  if (!first) return undefined
  // Object form: `Bun.spawnSync({ cmd: [...], ... })`.
  if (ts.isObjectLiteralExpression(first) && objectPropertyNames(first).has("cmd")) return first
  // Array/string form: the options object is the last object literal argument.
  const last = args[args.length - 1]
  return last && ts.isObjectLiteralExpression(last) ? last : undefined
}

/**
 * A synchronous child-process call that cannot be interrupted.
 *
 * `Bun.spawnSync`/`spawnSync` blocks the whole event loop, so neither
 * `ToolDeadline` nor the subagent stall watchdog can fire while it runs. A
 * `timeout` alone is not enough: the default kill is SIGTERM and a child that
 * traps it runs to completion (verified on Bun 1.3.14). Both `timeout` and
 * `killSignal: "SIGKILL"` are required (ADR-027).
 */
function matchSyncChildUnbounded(scan: Scan): void {
  if (isAllowedProcessSeam(scan.path)) return
  visit(scan.file, (node) => {
    if (!ts.isCallExpression(node) || !isSyncChildCall(node)) return
    const options = syncChildOptions(node)
    const names = options ? objectPropertyNames(options) : new Set<string>()
    const missing: string[] = []
    if (!names.has("timeout")) missing.push("timeout")
    if (!names.has("killSignal")) missing.push("killSignal")
    if (missing.length === 0) return
    emit(scan, "sync-child-unbounded", node, `missing ${missing.join(" + ")}: the call can block the event loop`)
  })
}

function matchListenerWithoutRemoval(scan: Scan): void {
  visit(scan.file, (node) => {
    if (!ts.isCallExpression(node)) return
    const expression = unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(expression)) return
    const removals = REGISTER_LISTENER.get(expression.name.text)
    if (!removals) return
    const emitter = expression.expression.getText(scan.file)
    // The entrypoint's own process listeners live exactly as long as the
    // process: there is no later moment at which they could be removed.
    if (emitter === "process" && isProcessEntrypoint(scan.path)) return
    const scope = scopeOf(node)
    if (hasListenerRemoval(scope, scan.file, emitter, removals)) return
    emit(scan, "listener-without-removal", node, `\`${emitter}.${expression.name.text}\` is never removed`)
  })
}

function matchTimerWithoutClear(scan: Scan): void {
  visit(scan.file, (node) => {
    if (!ts.isCallExpression(node) || !isTimerCall(node)) return
    const handle = handleOf(node, scan.file)
    if (handle.returned) return
    if (!handle.name) {
      emit(scan, "timer-without-clear", node, "timer handle is not stored")
      return
    }
    const scope = scopeOf(node)
    if (hasTimerClear(scope, scan.file, handle.name)) return
    emit(scan, "timer-without-clear", node, `\`${handle.name}\` is never cleared`)
  })
}

/** Ordered matchers; every rule has exactly one entry. */
const MATCHERS: ReadonlyArray<[(scan: Scan) => void, UnsafeRuleId]> = [
  [matchNonNullAssertion, "non-null-assertion"],
  [matchFloatingPromise, "floating-promise"],
  [matchUnawaitedAsyncCall, "unawaited-async-call"],
  [matchProcessExit, "process-exit"],
  [matchRawChildProcess, "raw-child-process"],
  [matchSpawnWithoutCleanup, "spawn-without-cleanup"],
  [matchListenerWithoutRemoval, "listener-without-removal"],
  [matchTimerWithoutClear, "timer-without-clear"],
  [matchSyncChildUnbounded, "sync-child-unbounded"],
]

/**
 * Scan one TypeScript source string.
 *
 * `path` is the repository-relative path; it is used for the finding and for
 * entrypoint/seam decisions, never resolved against the filesystem.
 */
export function scanUnsafeSource(path: string, source: string): AuditFinding[] {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind)
  const scan: Scan = { path, file, findings: [], occurrences: new Map() }
  for (const [matcher] of MATCHERS) matcher(scan)
  return scan.findings
}

/** Group findings by short rule id (the ratchet baseline key). */
export function countByRule(findings: readonly AuditFinding[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const finding of findings) {
    const short = finding.ruleId.startsWith("quality-ratchet/")
      ? finding.ruleId.slice("quality-ratchet/".length)
      : finding.ruleId
    counts[short] = (counts[short] ?? 0) + 1
  }
  return counts
}
