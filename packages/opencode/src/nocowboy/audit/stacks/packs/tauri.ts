/**
 * Tauri StackPack — the webview security surface.
 *
 * Tauri is not "Rust with a window": the webview is untrusted, so the
 * capability allowlist, the content security policy and every IPC command are
 * the actual boundary between the page and the machine. These three rules read
 * the configuration and the Rust command handlers; Rust-only defects (unsafe,
 * blocking the UI thread, bundling) belong to the Rust GUI pack, not here.
 */

import { lineAt, lineText, matchingClose, sourceMatches, splitTopLevel, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch, StackSource } from "../types"

import FIXTURES from "./fixtures/tauri.json"

const VERSION = "1.0.0"

const ALLOWLIST_KEY = /"allowlist"\s*:\s*\{/
const ALLOWLIST_ALL = /"all"\s*:\s*true\b/
const PERMISSIONS_KEY = /"permissions"\s*:\s*\[/
const WILDCARD_PERMISSION = /"(?:\*|[a-z0-9_-]+:\*)"/i
const CSP_OFF = /"csp"\s*:\s*(?:null\b|"")/g
const COMMAND = /#\[\s*tauri::command(?:\s*\([^)]*\))?\s*\]/g
const FN_SIGNATURE = /\b(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/
const INJECTED = /^(?:tauri::)?(?:State|AppHandle|Window|WebviewWindow|Webview|Menu|TrayIcon)\b/
const RAW_PRIMITIVE = /^(?:String|str|char|bool|[iu](?:8|16|32|64|128|size)|f(?:32|64))\b/
const VALIDATION =
  /\b(?:if|match|validate|ensure!?|assert!?|matches!)\b|\.parse\s*(?:::[^;()]+)?\s*\(|\.(?:is_empty|len)\s*\(|serde_json::from_str|TryFrom/
function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

/** `tauri.conf.json` and the platform variants Tauri merges over it. */
function isTauriConfig(path: string): boolean {
  return /^tauri(?:\.[\w-]+)?\.conf\.json5?$/.test(baseName(path))
}

/** A capability file grants permissions to windows; it is config, not source. */
function isCapabilityFile(path: string): boolean {
  return /(?:^|\/)capabilities\/[^/]+\.json5?$/.test(path)
}

function isSource(path: string): boolean {
  return /\.rs$/.test(path)
}

/** `"all": true` inside a v1 `allowlist` block; a bare `all` key is not a grant. */
function allowlistAll(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  const keys = new RegExp(ALLOWLIST_KEY.source, "g")
  let key: RegExpExecArray | null
  while ((key = keys.exec(source)) !== null) {
    const open = key.index + key[0].length - 1
    const close = matchingClose(source, open)
    if (close === -1) continue
    const block = source.slice(open, close + 1)
    const grants = new RegExp(ALLOWLIST_ALL.source, "g")
    let grant: RegExpExecArray | null
    while ((grant = grants.exec(block)) !== null) {
      const index = open + grant.index
      const keyLine = lineText(source, key.index)
      const grantLine = lineText(source, index)
      out.push({ line: lineAt(source, index), evidence: keyLine === grantLine ? grantLine : `${keyLine} ${grantLine}` })
    }
    keys.lastIndex = close + 1
  }
  return out
}

/** A `*` or `<plugin>:*` wildcard inside a `permissions` array. */
function wildcardPermissions(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  const keys = new RegExp(PERMISSIONS_KEY.source, "g")
  let key: RegExpExecArray | null
  while ((key = keys.exec(source)) !== null) {
    const open = key.index + key[0].length - 1
    const close = matchingClose(source, open)
    if (close === -1) continue
    const wildcard = WILDCARD_PERMISSION.exec(source.slice(open + 1, close))
    if (wildcard) {
      const index = open + 1 + wildcard.index
      const keyLine = lineText(source, key.index)
      const grantLine = lineText(source, index)
      out.push({ line: lineAt(source, index), evidence: keyLine === grantLine ? grantLine : `${keyLine} ${grantLine}` })
    }
    keys.lastIndex = close + 1
  }
  return out
}

/** A v1 allowlist and v2 capabilities are separate grants; each is read in place. */
function capabilitiesAll(file: StackSource): StackRuleMatch[] {
  const allowlist = isTauriConfig(file.path) ? allowlistAll(file.source) : []
  return [...allowlist, ...wildcardPermissions(file.source)]
}

function cspDisabled(source: string): StackRuleMatch[] {
  return sourceMatches(source, CSP_OFF)
}

function baseType(type: string): string {
  return type
    .replace(/^&\s*/, "")
    .replace(/^'\w+\s*/, "")
    .replace(/^mut\s+/, "")
    .trim()
}

/** A parameter that carries webview input instead of framework state. */
function rawInput(parameter: string): string | undefined {
  const colon = parameter.indexOf(":")
  if (colon === -1) return undefined
  const declared = parameter.slice(colon + 1).trim()
  const base = baseType(declared)
  if (!base || INJECTED.test(base)) return undefined
  const option = /^Option\s*<\s*([\s\S]+?)\s*>$/.exec(base)
  const captured = option?.[1]
  const inner = captured ? baseType(captured) : base
  if (RAW_PRIMITIVE.test(inner)) return parameter.trim()
  if (/^Vec\s*<\s*(?:u8|u16|u32|u64|i8|i16|i32|i64|String)\s*>/.test(inner)) return parameter.trim()
  if (/^&\s*\[u8\]/.test(inner)) return parameter.trim()
  return undefined
}

/** Every `#[tauri::command]` handler that takes raw input and never checks it. */
function unvalidatedCommands(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  const pattern = new RegExp(COMMAND.source, "g")
  let attribute: RegExpExecArray | null
  while ((attribute = pattern.exec(source)) !== null) {
    const rest = source.slice(attribute.index + attribute[0].length)
    const signature = FN_SIGNATURE.exec(rest)
    if (!signature) continue
    const signatureIndex = attribute.index + attribute[0].length + signature.index
    const open = signatureIndex + signature[0].length - 1
    const close = matchingClose(source, open)
    if (close === -1) continue
    const brace = source.indexOf("{", close)
    if (brace === -1) continue
    const bodyClose = matchingClose(source, brace)
    if (bodyClose === -1) continue
    const body = source.slice(brace + 1, bodyClose)
    const raw = splitTopLevel(source.slice(open + 1, close)).filter(rawInput)
    pattern.lastIndex = bodyClose
    if (raw.length === 0 || VALIDATION.test(body)) continue
    out.push({
      line: lineAt(source, signatureIndex),
      evidence: lineText(source, signatureIndex),
      symbol: signature[1],
      message: `unvalidated parameter \`${raw[0]}\``,
    })
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "capabilities-all",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Tauri capabilities and allowlist",
    message: "Tauri grants every permission (`all: true` or a wildcard capability)",
    match: whenPath(
      (path) => isTauriConfig(path) || isCapabilityFile(path),
      capabilitiesAll,
    ),
    examples: FIXTURES.examples["capabilities-all"],
    rationale:
      "A capability file is the least-privilege boundary between the webview and the host: `all: true` or a `*` permission hands the page every plugin command, so one XSS becomes full filesystem and shell access.",
    fix: "List only the permission identifiers the window actually calls and keep remote URLs out of the default capability.",
    source: "Tauri documentation: capabilities and permission identifiers",
  },
  {
    id: "csp-disabled",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Tauri webview security configuration",
    message: "The webview Content Security Policy is explicitly disabled (`null` or empty)",
    match: whenPath(isTauriConfig, (file) => cspDisabled(file.source)),
    examples: FIXTURES.examples["csp-disabled"],
    rationale:
      "Tauri injects the configured CSP into the webview; `null` removes the header, so an injected script may load remote code and reach the IPC bridge.",
    fix: "Set `app.security.csp` to a policy with explicit `default-src`/`script-src`/`connect-src` sources instead of `null`.",
    source: "Tauri documentation: Content Security Policy",
  },
  {
    id: "ipc-unvalidated",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Tauri IPC commands",
    message: "A Tauri IPC command accepts raw webview input without validation",
    match: whenPath(isSource, (file) => unvalidatedCommands(file.source)),
    examples: FIXTURES.examples["ipc-unvalidated"],
    rationale:
      "A `#[tauri::command]` argument is a JSON value sent by the webview; a command that takes a raw `String`/number and never checks it passes untrusted input into the host.",
    fix: "Take a deserialized request type (or parse and check the raw value) and reject invalid input before touching the filesystem, shell or network.",
    source: "Tauri documentation: calling Rust from the frontend",
  },
]

export const TAURI_PACK: StackPack = {
  id: "tauri",
  title: "Tauri",
  language: "rust",
  frameworks: ["@tauri-apps/api", "tauri"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["@tauri-apps/api", "tauri"],
    configFiles: ["tauri.conf.json", "tauri.conf.json5"],
    conventions: ["(?:^|/)src-tauri/"],
  },
  rules: RULES,
  semantic: {
    focus: [
      "capabilities and allowlists: wildcard or `all` grants",
      "webview CSP, remote origins and navigation",
      "IPC command input validation and error handling",
      "updater signing, sidecar permissions and secrets",
    ],
    idioms: [
      "a capability `permissions` list is the least-privilege boundary for a window",
      "`app.security.csp` is injected into the webview and gates what it may load",
      "a `#[tauri::command]` parameter is untrusted input from the webview",
    ],
    contextRecipe: [
      "`src-tauri/tauri.conf.json` and the capability files",
      "the Rust command handlers and their input types",
      "the updater configuration and its public key",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Tauri documentation: capabilities, CSP and IPC commands",
  version: VERSION,
}
