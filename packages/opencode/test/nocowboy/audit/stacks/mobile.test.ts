/**
 * Mobile StackPacks: Capacitor, Flutter and React Native.
 *
 * The packs' own bad/good fixtures and corpus are executed by the shared
 * conformance suite; this file proves the end-to-end run — detection from the
 * mobile signals, the defects the audit is required to catch, clean cases with
 * zero false positives, the native-build `unchecked` hole and the mobile report
 * section with its evidence.
 *
 * Fixtures are built the way a real repository looks: a dependency or a config
 * file detects the platform, and the rules read the native artifacts that carry
 * the decision (manifest, Gradle build, Info.plist).
 */

import { describe, expect, test } from "bun:test"
import {
  createStackPackRegistry,
  detectStacks,
  renderMobileSection,
  renderStackSection,
  runStackAudit,
  scanStack,
  stackRuleId,
  type StackDetectionInput,
  type StackPack,
  type StackSource,
} from "../../../../src/nocowboy/audit/stacks"
import { isStackManifestPath } from "../../../../src/nocowboy/audit/stacks/manifest"
import { CAPACITOR_PACK } from "../../../../src/nocowboy/audit/stacks/packs/capacitor"
import { FLUTTER_PACK } from "../../../../src/nocowboy/audit/stacks/packs/flutter"
import { REACT_NATIVE_PACK } from "../../../../src/nocowboy/audit/stacks/packs/react-native"

const ANDROID_SCHEMA = "http" + "://" + "schemas.android.com/apk/res/android"

function source(path: string, source: string): StackSource {
  return { path, source }
}

/**
 * Approximate cost of one pack as a prompt fragment: 4 characters to a token
 * over its serialized metadata, fixtures and recipe. Growth in a mobile pack is
 * a visible decision, not silent context drift.
 */
function estimateStackPackTokens(pack: StackPack): number {
  const payload = {
    id: pack.id,
    title: pack.title,
    language: pack.language,
    frameworks: pack.frameworks,
    priority: pack.priority,
    kind: pack.kind,
    detection: pack.detection,
    rules: pack.rules.map((rule) => ({
      id: rule.id,
      version: rule.version,
      severity: rule.severity,
      detector: rule.detector,
      scope: rule.scope,
      message: rule.message,
      examples: rule.examples,
      rationale: rule.rationale,
      fix: rule.fix,
      source: rule.source,
    })),
    semantic: pack.semantic,
    source: pack.source,
    version: pack.version,
  }
  return Math.ceil(JSON.stringify(payload).length / 4)
}

function detectionInput(files: readonly StackSource[]): StackDetectionInput {
  return {
    paths: files.map((file) => file.path),
    manifests: files.filter((file) => isStackManifestPath(file.path)),
  }
}

function manifest(options: { permissions?: readonly string[]; autoVerify?: boolean } = {}): string {
  const permissions = options.permissions ?? ["INTERNET"]
  const verify = options.autoVerify === false ? "" : ' android:autoVerify="true"'
  return [
    `<manifest xmlns:android="${ANDROID_SCHEMA}">`,
    ...permissions.map((name) => `  <uses-permission android:name="android.permission.${name}" />`),
    '  <application android:label="Shop">',
    '    <activity android:name=".MainActivity" android:exported="true">',
    `      <intent-filter${verify}>`,
    '        <action android:name="android.intent.action.VIEW" />',
    '        <category android:name="android.intent.category.DEFAULT" />',
    '        <data android:scheme="https" android:host="shop.example" />',
    "      </intent-filter>",
    "    </activity>",
    "  </application>",
    "</manifest>",
    "",
  ].join("\n")
}

function gradle(signing: "debug" | "release"): string {
  return [
    "android {",
    "    buildTypes {",
    "        debug {",
    "            signingConfig signingConfigs.debug",
    "        }",
    "        release {",
    `            signingConfig signingConfigs.${signing}`,
    "        }",
    "    }",
    "}",
    "",
  ].join("\n")
}

function plist(arbitraryLoads: boolean): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0">',
    "<dict>",
    "  <key>CFBundleIdentifier</key>",
    "  <string>shop.example</string>",
    "  <key>NSAppTransportSecurity</key>",
    "  <dict>",
    "    <key>NSAllowsArbitraryLoads</key>",
    `    <${arbitraryLoads ? "true" : "false"}/>`,
    "  </dict>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n")
}

const CAPACITOR_CONFIG_CLEAN = [
  "const config = {",
  '  appId: "shop.puppetmaster.app",',
  '  webDir: "build/client",',
  "  android: { allowMixedContent: false },",
  '  server: { androidScheme: "https" },',
  "}",
  "",
  "export default config",
  "",
].join("\n")

const CAPACITOR_PROJECT_CLEAN = [
  source("package.json", JSON.stringify({ name: "shop", dependencies: { "@capacitor/core": "7.0.0" } })),
  source("capacitor.config.ts", CAPACITOR_CONFIG_CLEAN),
  source("android/app/src/main/AndroidManifest.xml", manifest()),
]

const CAPACITOR_PROJECT_DEFECT = [
  source("package.json", JSON.stringify({ name: "shop", dependencies: { "@capacitor/core": "7.0.0" } })),
  source(
    "capacitor.config.ts",
    [
      "const config = {",
      '  appId: "shop.puppetmaster.app",',
      "  android: { allowMixedContent: true },",
      '  server: { androidScheme: "http" },',
      "}",
      "",
      "export default config",
      "",
    ].join("\n"),
  ),
  source("android/app/src/main/AndroidManifest.xml", manifest({ permissions: ["INTERNET", "READ_SMS", "READ_CONTACTS"] })),
]

const FLUTTER_PROJECT_CLEAN = [
  source("pubspec.yaml", 'name: shop\ndependencies:\n  flutter:\n    sdk: flutter\n'),
  source(
    "lib/src/session.dart",
    [
      "import 'package:flutter_secure_storage/flutter_secure_storage.dart'",
      "",
      "Future<void> saveSession(String token) async {",
      "  const storage = FlutterSecureStorage()",
      "  await storage.write(key: 'auth_token', value: token)",
      "}",
      "",
    ].join("\n"),
  ),
  source("lib/src/api.dart", 'class Api {\n  static const base = "https' + "://" + 'api.shop.example"\n}\n'),
  source("android/app/src/main/AndroidManifest.xml", manifest()),
  source("android/app/build.gradle", gradle("release")),
  source("ios/Runner/Info.plist", plist(false)),
]

const FLUTTER_PROJECT_DEFECT = [
  source("pubspec.yaml", 'name: shop\ndependencies:\n  flutter:\n    sdk: flutter\n'),
  source(
    "lib/src/session.dart",
    [
      "import 'package:shared_preferences/shared_preferences.dart'",
      "",
      "Future<void> saveSession(String token) async {",
      "  final prefs = await SharedPreferences.getInstance()",
      "  await prefs.setString('auth_token', token)",
      "}",
      "",
    ].join("\n"),
  ),
  source("lib/src/api.dart", 'class Api {\n  static const base = "http' + "://" + 'api.shop.example"\n}\n'),
  source("android/app/src/main/AndroidManifest.xml", manifest({ permissions: ["INTERNET", "READ_SMS"], autoVerify: false })),
  source("android/app/build.gradle", gradle("debug")),
]

const REACT_NATIVE_PROJECT_CLEAN = [
  source(
    "package.json",
    JSON.stringify({ name: "shop", dependencies: { "react-native": "0.76.0", "react-native-keychain": "9.0.0" } }),
  ),
  source(
    "src/auth/session.ts",
    [
      'import * as Keychain from "react-native-keychain"',
      "",
      "export async function saveSession(accessToken: string) {",
      '  await Keychain.setGenericPassword("session", accessToken)',
      "}",
      "",
    ].join("\n"),
  ),
  source("src/api/client.ts", 'export const BASE_URL = "https' + "://" + 'api.shop.example"\n'),
  source("android/app/src/main/AndroidManifest.xml", manifest()),
  source("android/app/build.gradle", gradle("release")),
]

const REACT_NATIVE_PROJECT_DEFECT = [
  source("package.json", JSON.stringify({ name: "shop", dependencies: { "react-native": "0.76.0" } })),
  source(
    "src/auth/session.ts",
    [
      'import AsyncStorage from "@react-native-async-storage/async-storage"',
      "",
      "export async function saveSession(accessToken: string) {",
      '  await AsyncStorage.setItem("auth_token", accessToken)',
      "}",
      "",
    ].join("\n"),
  ),
  source("android/app/src/main/AndroidManifest.xml", manifest({ permissions: ["INTERNET", "READ_SMS"] })),
]

async function audit(files: readonly StackSource[]) {
  return runStackAudit({
    registry: createStackPackRegistry(),
    detection: {
      paths: files.map((file) => file.path),
      manifests: files.filter((file) => isStackManifestPath(file.path)),
    },
    files,
  })
}

describe("mobile detection", () => {
  test("Capacitor is detected from its dependency and config, never as unsupported", () => {
    const detection = detectStacks(detectionInput(CAPACITOR_PROJECT_CLEAN))
    const stack = detection.stacks.find((entry) => entry.id === "capacitor")
    expect(stack?.packageRoot).toBe("")
    expect(stack?.evidence.some((entry) => entry.includes("@capacitor/core"))).toBe(true)
    expect(stack?.evidence.some((entry) => entry.includes("capacitor.config.ts"))).toBe(true)
    expect(detection.unsupported).toEqual([])
  })

  test("Flutter is detected from its config file alone", () => {
    const detection = detectStacks(detectionInput([source("pubspec.yaml", "name: shop\n")]))
    const stack = detection.stacks.find((entry) => entry.id === "flutter")
    expect(stack?.language).toBe("dart")
    expect(stack?.evidence.some((entry) => entry.includes("pubspec.yaml"))).toBe(true)
    expect(detection.unsupported).toEqual([])
  })

  test("a Flutter or React Native project is never detected as Capacitor", () => {
    // All three platforms ship `android/app/src/main/AndroidManifest.xml`; a
    // manifest path is therefore rule input, never a Capacitor detection signal.
    for (const files of [FLUTTER_PROJECT_CLEAN, REACT_NATIVE_PROJECT_CLEAN]) {
      const detection = detectStacks(detectionInput(files))
      expect(detection.stacks.map((entry) => entry.id)).not.toContain("capacitor")
    }
  })

  test("React Native is detected from `react-native` and from an Expo project", () => {
    for (const dependency of ["react-native", "expo"]) {
      const detection = detectStacks(
        detectionInput([source("package.json", JSON.stringify({ name: "shop", dependencies: { [dependency]: "1.0.0" } }))]),
      )
      expect(detection.stacks.map((entry) => entry.id)).toContain("react-native")
    }
  })

  test("the three mobile packs are registered and keep a prompt-sized budget", async () => {
    const registry = createStackPackRegistry()
    for (const id of ["capacitor", "flutter", "react-native"]) {
      expect(registry.ids()).toContain(id)
      const pack = await registry.load(id)
      if (!pack) throw new Error(`${id} did not load`)
      expect(pack.rules.length).toBeGreaterThanOrEqual(5)
      expect(pack.rules.length).toBeLessThanOrEqual(8)
      expect(pack.corpus.clean.length).toBeGreaterThan(0)
      expect(pack.corpus.defect.length).toBe(pack.rules.length)
      const tokens = estimateStackPackTokens(pack)
      expect(tokens).toBeGreaterThan(0)
      expect(tokens).toBeLessThanOrEqual(3000)
    }
  })
})

describe("mobile defects", () => {
  test("Capacitor: a non-https scheme, mixed content and excess permissions are caught with evidence", async () => {
    const result = await audit(CAPACITOR_PROJECT_DEFECT)
    const ids = result.findings.map((finding) => finding.ruleId).sort()
    expect(new Set(ids)).toEqual(
      new Set([
        stackRuleId("capacitor", "android-scheme-insecure"),
        stackRuleId("capacitor", "mixed-content"),
        stackRuleId("capacitor", "excess-permission"),
      ]),
    )
    const scheme = result.findings.find((finding) => finding.ruleId === stackRuleId("capacitor", "android-scheme-insecure"))
    expect(scheme?.evidence[0]).toContain("androidScheme")
    const mixed = result.findings.find((finding) => finding.ruleId === stackRuleId("capacitor", "mixed-content"))
    expect(mixed?.evidence[0]).toContain("allowMixedContent")
    const permissions = result.findings.filter(
      (finding) => finding.ruleId === stackRuleId("capacitor", "excess-permission"),
    )
    expect(permissions.map((finding) => finding.message).join("\n")).toContain("READ_SMS")
    expect(permissions.every((finding) => finding.path.endsWith("AndroidManifest.xml"))).toBe(true)
    expect(result.coverage.find((entry) => entry.id === "capacitor")?.status).toBe("checked")
  })

  test("Flutter: insecure storage, cleartext HTTP, permissions, app links and signing are caught", async () => {
    const result = await audit(FLUTTER_PROJECT_DEFECT)
    const ids = new Set(result.findings.map((finding) => finding.ruleId))
    for (const rule of [
      "insecure-token-storage",
      "cleartext-http",
      "excess-permission",
      "unverified-app-link",
      "release-debug-signing",
    ]) {
      expect(ids.has(stackRuleId("flutter", rule))).toBe(true)
    }
    const storage = result.findings.find((finding) => finding.ruleId === stackRuleId("flutter", "insecure-token-storage"))
    expect(storage?.evidence[0]).toContain("auth_token")
    const signing = result.findings.find((finding) => finding.ruleId === stackRuleId("flutter", "release-debug-signing"))
    expect(signing?.evidence[0]).toContain("signingConfigs.debug")
  })

  test("React Native: plaintext token storage and excess permissions are caught", async () => {
    const result = await audit(REACT_NATIVE_PROJECT_DEFECT)
    const ids = new Set(result.findings.map((finding) => finding.ruleId))
    expect(ids.has(stackRuleId("react-native", "insecure-token-storage"))).toBe(true)
    expect(ids.has(stackRuleId("react-native", "excess-permission"))).toBe(true)
    const storage = result.findings.find(
      (finding) => finding.ruleId === stackRuleId("react-native", "insecure-token-storage"),
    )
    expect(storage?.evidence[0]).toContain("AsyncStorage")
  })
})

describe("mobile clean cases and native build", () => {
  const clean = [
    { id: "capacitor", files: CAPACITOR_PROJECT_CLEAN },
    { id: "flutter", files: FLUTTER_PROJECT_CLEAN },
    { id: "react-native", files: REACT_NATIVE_PROJECT_CLEAN },
  ] as const

  for (const project of clean) {
    test(`a clean ${project.id} project produces no finding and is checked`, async () => {
      const result = await audit(project.files)
      expect(result.findings).toEqual([])
      const row = result.coverage.find((entry) => entry.id === project.id)
      expect(row?.status).toBe("checked")
      expect(row?.findings).toBe(0)
      const native = result.coverage.find((entry) => entry.id === `${project.id}-native-build`)
      expect(native?.status).toBe("unchecked")
      expect(native?.reason).toContain("artifact")
    })
  }

  test("a clean mobile project still reports the native build as unchecked, not clean", async () => {
    const result = await audit(CAPACITOR_PROJECT_CLEAN)
    const text = renderStackSection(result.coverage).join("\n")
    expect(text).toContain("### Mobile")
    expect(text).toContain("`capacitor-native-build`")
    expect(text).toContain("Native builds:")
    expect(text).toContain("unchecked — native build and store signing are manual attestation")
  })

  test("a JSON Capacitor config is scanned and reported, unrelated JSON stays silent", async () => {
    const files = [
      source("package.json", JSON.stringify({ name: "shop", dependencies: { "@capacitor/core": "7.0.0" } })),
      source(
        "capacitor.config.json",
        JSON.stringify({ appId: "shop.example", android: { allowMixedContent: true }, server: { androidScheme: "http" } }),
      ),
      source("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true } })),
    ]
    const result = await audit(files)
    const ids = result.findings.map((finding) => finding.ruleId).sort()
    expect(ids).toEqual(
      [
        stackRuleId("capacitor", "android-scheme-insecure"),
        stackRuleId("capacitor", "mixed-content"),
      ].sort(),
    )
    expect(result.findings.every((finding) => finding.path === "capacitor.config.json")).toBe(true)
    // JSON is admitted repo-wide as framework configuration (Tauri's sibling
    // item), so both JSON files reach the matchers; `package.json` stays out as
    // detection input, and the path-gated rules report only the Capacitor config.
    expect(result.coverage.find((entry) => entry.id === "capacitor")?.files).toBe(2)
  })

  test("a native artifact is recorded as evidence instead of an unchecked hole", async () => {
    const files = [
      ...CAPACITOR_PROJECT_CLEAN,
      source("android/app/build/outputs/apk/release/app-release.apk", "binary"),
    ]
    const result = await audit(files)
    expect(result.coverage.find((entry) => entry.id === "capacitor-native-build")).toBeUndefined()
    const row = result.coverage.find((entry) => entry.id === "capacitor")
    expect(row?.evidence.some((entry) => entry.includes("app-release.apk"))).toBe(true)
  })
})

describe("mobile report section", () => {
  test("the section lists each platform and its rule evidence", async () => {
    const result = await audit(CAPACITOR_PROJECT_DEFECT)
    const section = renderMobileSection(result.coverage).join("\n")
    expect(section).toContain("### Mobile")
    expect(section).toContain("`capacitor`")
    expect(section).toContain("Mobile rule evidence:")
    expect(section).toContain("stack/capacitor/android-scheme-insecure")
    expect(section).toContain("androidScheme")
    const full = renderStackSection(result.coverage).join("\n")
    expect(full).toContain("### Mobile")
    expect(full).toContain("Native builds:")
  })

  test("a repository with no mobile stack renders no mobile section", () => {
    expect(
      renderMobileSection([
        {
          id: "nextjs",
          title: "Next.js",
          language: "typescript",
          frameworks: ["next"],
          priority: "P1",
          packageRoot: "",
          status: "checked",
          files: 1,
          findings: 0,
          rules: [],
          ranRules: [],
          ruleHits: [],
          evidence: [],
        },
      ]),
    ).toEqual([])
  })
})

describe("mobile packs stay honest", () => {
  test("each rule fires on its own bad fixture and stays silent on its good one", () => {
    for (const pack of [CAPACITOR_PACK, FLUTTER_PACK, REACT_NATIVE_PACK]) {
      for (const rule of pack.rules) {
        const bad = rule.match({ path: rule.examples.path, source: rule.examples.bad })
        const good = rule.match({ path: rule.examples.path, source: rule.examples.good })
        expect(bad.length).toBeGreaterThan(0)
        expect(good).toEqual([])
      }
    }
  })

  test("cleartext and plaintext-storage rules ignore loopback bases, URI ids and non-secret keys", () => {
    const cleartext = REACT_NATIVE_PACK.rules.find((rule) => rule.id === "cleartext-http")
    const storage = REACT_NATIVE_PACK.rules.find((rule) => rule.id === "insecure-token-storage")
    if (!cleartext || !storage) throw new Error("React Native pack lost a rule")
    const clean = REACT_NATIVE_PACK.corpus.clean[0]
    const file = (path: string) => {
      const found = clean?.files.find((candidate) => candidate.path === path)
      if (!found) throw new Error(`clean corpus lost ${path}`)
      return found
    }
    // A parsing base, a namespace id and a loopback origin are not requests.
    expect(cleartext.match(file("src/api/request-base.ts"))).toEqual([])
    // The file uses AsyncStorage, but it writes a non-secret key and the
    // credential-shaped string is a route, not a storage key.
    expect(storage.match(file("src/navigation/routes.ts"))).toEqual([])
  })

  test("a clean corpus case produces no scanning finding", () => {
    for (const pack of [CAPACITOR_PACK, FLUTTER_PACK, REACT_NATIVE_PACK]) {
      for (const testCase of pack.corpus.clean) {
        expect(scanStack(pack, testCase.files)).toEqual([])
      }
    }
  })
})
