/**
 * Capacitor StackPack.
 *
 * A Capacitor app is a web build wrapped in a native shell; the shell's config
 * decides which origins the WebView trusts and which native capabilities the
 * app asks for. The rules read the two files that make that decision —
 * `capacitor.config.*` and the Android manifest — because a defect here is not
 * visible in the web code the rest of the audit already reads.
 */

import { lineAt, lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { excessPermissions, isAndroidManifest } from "./mobile-shared"

import FIXTURES from "./fixtures/capacitor.json"

const VERSION = "1.0.0"

const CONFIG = /(?:^|\/)capacitor\.config\.(?:ts|js|json)$/

/**
 * A property key in either shape the config appears in: bare in a TypeScript
 * config (`androidScheme: "http"`), quoted in a JSON one. The lookbehind keeps
 * `server.androidScheme` matching and `serverAndroidScheme` from matching as if
 * it were the key.
 */
function propertyKey(name: string): string {
  return `(?<![A-Za-z0-9_$])["']?${name}["']?`
}

const ANDROID_SCHEME = new RegExp(`${propertyKey("androidScheme")}\\s*:\\s*["']([^"']*)["']`, "g")
const MIXED_CONTENT = new RegExp(`${propertyKey("allowMixedContent")}\\s*:\\s*true\\b`, "g")
const CLEARTEXT_SERVER = new RegExp(
  `(?:${propertyKey("cleartext")}\\s*:\\s*true\\b|${propertyKey("url")}\\s*:\\s*["']http://[^"']*["'])`,
  "g",
)
const WILDCARD_NAVIGATION = new RegExp(
  `${propertyKey("allowNavigation")}\\s*:\\s*\\[[^\\]]*["']\\*["']`,
  "g",
)

function androidSchemeInsecure(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  const pattern = new RegExp(ANDROID_SCHEME.source, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const scheme = match[1] ?? ""
    if (scheme.trim().toLowerCase() === "https") continue
    matches.push({ line: lineAt(source, match.index), evidence: lineText(source, match.index), message: `androidScheme is "${scheme}"` })
  }
  return matches
}

const RULES: StackRule[] = [
  {
    id: "android-scheme-insecure",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Capacitor `server.androidScheme`",
    message: "The Android WebView serve scheme is not `https`",
    match: whenPath(
      (path) => CONFIG.test(path),
      (file) => androidSchemeInsecure(file.source),
    ),
    examples: FIXTURES.examples["android-scheme-insecure"],
    rationale:
      "Capacitor serves the web build through a custom scheme; with anything but `https` the origin is not secure, so `__Host-` cookies and service workers are refused and the WebView loses the isolation a browser origin gives it.",
    fix: 'Set `server.androidScheme: "https"` and keep the default `https://localhost` origin.',
    source: "Capacitor documentation: config — server.androidScheme",
  },
  {
    id: "mixed-content",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Capacitor `android.allowMixedContent`",
    message: "The Android WebView accepts mixed content, so an `https` page may load `http` resources",
    match: whenPath(
      (path) => CONFIG.test(path),
      (file) => sourceMatches(file.source, MIXED_CONTENT),
    ),
    examples: FIXTURES.examples["mixed-content"],
    rationale:
      "Mixed content disables the transport guarantee: an attacker on the network can replace a script the page loads over `http`, and the audit cannot tell the injected code from the app's own.",
    fix: "Keep `android.allowMixedContent: false` and serve every asset over `https`.",
    source: "Capacitor documentation: config — android.allowMixedContent",
  },
  {
    id: "excess-permission",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Capacitor Android manifest permissions",
    message: "The Android manifest declares a Play-restricted permission",
    match: whenPath(isAndroidManifest, (file) => excessPermissions(file.source)),
    examples: FIXTURES.examples["excess-permission"],
    rationale:
      "A Play-restricted permission asks for data the app may not need and requires a review justification; a capability the web build never calls is a permission request users see and the store may reject.",
    fix: "Remove the declaration and add only the permissions the installed plugins actually use.",
    source: "Google Play policy: permissions and sensitive APIs",
  },
  {
    id: "cleartext-server",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Capacitor `server.cleartext` and `server.url`",
    message: "The Capacitor dev server config allows cleartext HTTP",
    match: whenPath(
      (path) => CONFIG.test(path),
      (file) => sourceMatches(file.source, CLEARTEXT_SERVER),
    ),
    examples: FIXTURES.examples["cleartext-server"],
    rationale:
      "`cleartext: true`, or a `server.url` with an `http` scheme, moves the whole app shell onto plaintext HTTP; every request and cookie then crosses the network in the clear.",
    fix: "Serve the app over `https` and delete the cleartext override.",
    source: "Capacitor documentation: config — server.cleartext, server.url",
  },
  {
    id: "wildcard-allow-navigation",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Capacitor `server.allowNavigation`",
    message: "`server.allowNavigation` contains a wildcard, so any origin may load inside the app WebView",
    match: whenPath(
      (path) => CONFIG.test(path),
      (file) => sourceMatches(file.source, WILDCARD_NAVIGATION),
    ),
    examples: FIXTURES.examples["wildcard-allow-navigation"],
    rationale:
      "`allowNavigation` decides which origins the app's own WebView may visit with the native bridge in reach; a wildcard hands that bridge to any page the user is sent to.",
    fix: "List the exact hosts the app navigates to instead of `*`.",
    source: "Capacitor documentation: config — server.allowNavigation",
  },
  {
    id: "missing-app-id",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Capacitor config identity",
    message: "The Capacitor config declares no `appId`, so the build falls back to the shared default bundle id",
    match: whenPath(
      (path) => CONFIG.test(path),
      (file) => (/\bappId\b/.test(file.source) ? [] : [{ line: 1, evidence: "config declares no appId" }]),
    ),
    examples: FIXTURES.examples["missing-app-id"],
    rationale:
      "`appId` is the bundle identifier the stores, push certificates and deep links key on; the fallback (`com.getcapacitor.app`) collides with every other app that omitted it.",
    fix: 'Set `appId` to the reverse-DNS identifier the store listing owns.',
    source: "Capacitor documentation: config — appId",
  },
]

export const CAPACITOR_PACK: StackPack = {
  id: "capacitor",
  title: "Capacitor",
  language: "typescript",
  frameworks: ["@capacitor/core"],
  priority: "P0",
  kind: "framework",
  detection: {
    // A Capacitor app always declares the core dependency (or its config); the
    // Android manifest is shared with every Flutter and React Native app, so it
    // is rule input, never a detection signal.
    dependencies: ["@capacitor/core"],
    configFiles: ["capacitor.config.ts", "capacitor.config.js", "capacitor.config.json"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "WebView origin: `androidScheme`, `server.url` and mixed content",
      "Permissions the native manifest declares against what the web build uses",
      "secure storage: Keychain/Keystore instead of WebView storage for tokens",
      "deep links and app links: verified hosts, no wildcard navigation",
      "bridge exposure and CSP inside the wrapped page",
      "offline cache and app lifecycle: resume, background and stale shell",
      "store signing, build reproducibility and update strategy",
      "privacy: store privacy manifest and data-safety declarations, PII, consent and on-device personal data (152-ФЗ)",
    ],
    idioms: [
      "Capacitor serves the web build from an `https` custom origin, not `file://`",
      "plugins declare their own Android permissions; extra ones are the app's choice",
      "the native bridge is reachable from every page the app WebView loads",
    ],
    contextRecipe: [
      "the Capacitor config: `capacitor.config.ts` server and android blocks",
      "the Android manifest and its permission and intent-filter entries",
      "the web-side auth module that stores the session",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Capacitor documentation: config, Android platform, security",
  version: VERSION,
}
