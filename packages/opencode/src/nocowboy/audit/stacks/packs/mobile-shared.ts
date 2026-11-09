/**
 * Shared matcher primitives for the mobile StackPacks.
 *
 * Capacitor, Flutter and React Native ship the same native artifacts — an
 * Android manifest, a Gradle build file, an iOS `Info.plist` — and the same
 * defect classes live there: a Play-restricted permission with no justified
 * use, an app link the platform never verifies, an App Transport Security
 * exception that re-enables cleartext, and a release build signed with the
 * debug key. A pack still declares its own rules, fixtures and corpus; nothing
 * here registers a rule on its own.
 *
 * Pure: source text in, matches out.
 */

import { lineAt, lineText, matchingClose } from "../match"
import type { StackRuleMatch } from "../types"

/**
 * Android permissions Google Play restricts: each declared one needs a
 * justification form at review. A web-view shell or a store app rarely has a
 * legitimate use, so a declaration is a defect the maintainer must explain.
 */
const PLAY_RESTRICTED_PERMISSIONS: readonly string[] = [
  "ACCESS_BACKGROUND_LOCATION",
  "MANAGE_EXTERNAL_STORAGE",
  "QUERY_ALL_PACKAGES",
  "READ_CALL_LOG",
  "READ_CONTACTS",
  "READ_PHONE_STATE",
  "READ_SMS",
  "RECEIVE_SMS",
  "REQUEST_INSTALL_PACKAGES",
  "SEND_SMS",
  "SYSTEM_ALERT_WINDOW",
  "WRITE_CONTACTS",
]

/** Path predicates: the native artifact each rule reads. */
export function isAndroidManifest(path: string): boolean {
  return /(?:^|\/)AndroidManifest\.xml$/.test(path)
}

export function isIosInfoPlist(path: string): boolean {
  return /(?:^|\/)Info\.plist$/.test(path)
}

export function isAndroidGradle(path: string): boolean {
  return /(?:^|\/)android\/app\/build\.gradle(?:\.kts)?$/.test(path)
}

const USES_PERMISSION = /<uses-permission\b[^>]*android:name\s*=\s*["']android\.permission\.([A-Z0-9_]+)["'][^>]*>/g

/** Every `<uses-permission>` naming a Play-restricted permission. */
export function excessPermissions(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  const pattern = new RegExp(USES_PERMISSION.source, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const name = match[1]
    if (!name || !PLAY_RESTRICTED_PERMISSIONS.includes(name)) continue
    matches.push({ line: lineAt(source, match.index), evidence: lineText(source, match.index), message: name })
  }
  return matches
}

const INTENT_FILTER = /(<intent-filter\b[^>]*>)([\s\S]*?)(<\/intent-filter>)/g
const HTTP_SCHEME = /android:scheme\s*=\s*["']https?["']/
const AUTO_VERIFY = /android:autoVerify\s*=\s*["']true["']/

/**
 * An `http(s)` intent filter without `android:autoVerify="true"`. Android then
 * lets any installed app claim the same host, so an attacker's app receives
 * the link and its tokens.
 */
export function unverifiedAppLinks(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  const pattern = new RegExp(INTENT_FILTER.source, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const head = match[1] ?? ""
    const body = match[2] ?? ""
    if (!HTTP_SCHEME.test(body)) continue
    if (AUTO_VERIFY.test(head)) continue
    matches.push({ line: lineAt(source, match.index), evidence: lineText(source, match.index) })
  }
  return matches
}

const ATS_EXCEPTION =
  /<key>\s*(NSAllowsArbitraryLoads(?:InWebContent|ForMedia)?)\s*<\/key>\s*<true\s*\/>/g

/** An App Transport Security exception that re-enables cleartext HTTP. */
export function arbitraryLoads(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  const pattern = new RegExp(ATS_EXCEPTION.source, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    matches.push({ line: lineAt(source, match.index), evidence: lineText(source, match.index), message: match[1] })
  }
  return matches
}

const DEBUG_SIGNING = /\bsigningConfig\s*=?\s*signingConfigs\.debug\b/

/**
 * A `release` build type that signs with `signingConfigs.debug`. Every mobile
 * template keeps the debug config for the debug variant, so the rule reads the
 * release block only: the defect is the release variant reusing it.
 */
export function releaseSignedWithDebugKey(source: string): StackRuleMatch[] {
  if (!/\bbuildTypes\s*\{/.test(source)) return []
  const matches: StackRuleMatch[] = []
  const seen = new Set<number>()
  const buildTypes = /\bbuildTypes\s*\{/g
  let head: RegExpExecArray | null
  while ((head = buildTypes.exec(source)) !== null) {
    const open = head.index + head[0].length - 1
    const close = matchingClose(source, open)
    if (close === -1) continue
    const bodyStart = open + 1
    const body = source.slice(bodyStart, close)
    const release = /\brelease\s*\{/g
    let block: RegExpExecArray | null
    while ((block = release.exec(body)) !== null) {
      const releaseOpen = bodyStart + block.index + block[0].length - 1
      const releaseClose = matchingClose(source, releaseOpen)
      if (releaseClose === -1) continue
      const signing = DEBUG_SIGNING.exec(source.slice(releaseOpen + 1, releaseClose))
      if (!signing) continue
      const at = releaseOpen + 1 + signing.index
      if (seen.has(at)) continue
      seen.add(at)
      matches.push({ line: lineAt(source, at), evidence: lineText(source, at) })
    }
    buildTypes.lastIndex = close + 1
  }
  return matches
}

/**
 * A quoted `http://` URL literal. Loopback hosts are excluded: on a phone
 * `localhost` is the device itself, so such a literal is a URL-parsing base
 * (`new URL(request.url, "http://localhost")`), never a request that leaves the
 * device — reporting it would be a false positive.
 */
const CLEARTEXT_URL = /["'`]http:\/\/[^"'`\s]+/g

/**
 * A host that never leaves the device: loopback, and any `*.localhost` (browsers
 * and the Tauri custom protocol treat the whole TLD as loopback). A literal
 * against such a host is a URL-parsing base, not a request.
 */
const LOOPBACK_HOST =
  /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost)$/

/**
 * Hosts that a literal uses as a URI identifier, not as an endpoint: XML
 * namespaces, `$schema` ids and RDF vocabularies. No client calls them, so
 * flagging one would be a false positive.
 */
const URI_IDENTIFIER_HOST =
  /^(?:www\.w3\.org|schemas\.android\.com|json-schema\.org|cyclonedx\.org|ns\.adobe\.com|purl\.org|xmlns\.com|www\.xml\.org)$/

/** A quoted `http://` URL literal: the request leaves the device in cleartext. */
export function cleartextHttpLiteral(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  const pattern = new RegExp(CLEARTEXT_URL.source, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const authority = (match[0].slice(1).slice("http://".length).split(/[/?#]/)[0] ?? "").replace(/^[^@]*@/, "")
    const host = authority.replace(/:\d+$/, "").toLowerCase()
    if (LOOPBACK_HOST.test(host) || URI_IDENTIFIER_HOST.test(host)) continue
    matches.push({ line: lineAt(source, match.index), evidence: lineText(source, match.index) })
  }
  return matches
}

/** A credential-shaped storage key. */
const SECRET_WORD = /token|secret|password|passwd|api[_-]?key|jwt|credential|authorization/i

/**
 * The write APIs of the plaintext stores (`AsyncStorage`, `SharedPreferences`),
 * with the storage key as the first argument. Matching the write call, not any
 * quoted string, is what keeps the rule off a route named `/password-reset` or
 * an i18n label: only a key actually written to the plaintext store counts.
 */
const PLAINTEXT_WRITE =
  /\.(?:setItem|multiSet|setString|setStringList|putString)\s*\(\s*["'`]([^"'`\n]*)["'`]/g

/**
 * A credential written through a plaintext store. `store` identifies the store
 * the file uses (SharedPreferences, AsyncStorage); a key literal that does not
 * name a credential is not reported.
 */
export function credentialInPlaintext(source: string, store: RegExp): StackRuleMatch[] {
  if (!store.test(source)) return []
  const matches: StackRuleMatch[] = []
  const pattern = new RegExp(PLAINTEXT_WRITE.source, "g")
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    if (!SECRET_WORD.test(match[1] ?? "")) continue
    matches.push({ line: lineAt(source, match.index), evidence: lineText(source, match.index) })
  }
  return matches
}
