/**
 * React Native StackPack.
 *
 * The JavaScript bundle runs in Hermes behind a native host: the API client
 * stores the session in `AsyncStorage` (unencrypted), and the native project
 * decides permissions, app links and release signing. The pack reads the two
 * sides — the TS/JS module and the Android/iOS build files — because neither
 * the language packs nor the web rules can see the other.
 */

import { whenPath } from "../match"
import type { StackPack, StackRule } from "../types"
import {
  arbitraryLoads,
  cleartextHttpLiteral,
  credentialInPlaintext,
  excessPermissions,
  isAndroidGradle,
  isAndroidManifest,
  isIosInfoPlist,
  releaseSignedWithDebugKey,
  unverifiedAppLinks,
} from "./mobile-shared"

import FIXTURES from "./fixtures/react-native.json"

const VERSION = "1.0.0"

const SCRIPT = /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/
const ASYNC_STORAGE = /\bAsyncStorage\b/

const RULES: StackRule[] = [
  {
    id: "insecure-token-storage",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "React Native credential storage on `AsyncStorage`",
    message: "A credential is stored in `AsyncStorage`, which is an unencrypted SQLite/file store",
    match: whenPath((path) => SCRIPT.test(path), (file) => credentialInPlaintext(file.source, ASYNC_STORAGE)),
    examples: FIXTURES.examples["insecure-token-storage"],
    rationale:
      "`AsyncStorage` is plaintext inside the app sandbox; on a rooted or jailbroken device, in a filesystem backup or through a debug build the refresh token is readable and the session is stolen.",
    fix: "Store credentials in the Keychain/Keystore (`expo-secure-store`, `react-native-keychain`) and keep only non-secret keys in `AsyncStorage`.",
    source: "React Native community: AsyncStorage is not encrypted; use Keychain/Keystore for secrets",
  },
  {
    id: "cleartext-http",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "React Native API base URL",
    message: "The JS client calls an `http://` URL, so the request crosses the network in cleartext",
    match: whenPath((path) => SCRIPT.test(path), (file) => cleartextHttpLiteral(file.source)),
    examples: FIXTURES.examples["cleartext-http"],
    rationale:
      "A cleartext URL bypasses TLS; Android's default network policy blocks it in release, so the call fails only in the build the user runs.",
    fix: "Call the `https` endpoint and delete the cleartext exception from the Android network security config.",
    source: "Android documentation: cleartext traffic policy",
  },
  {
    id: "excess-permission",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "React Native Android manifest permissions",
    message: "The Android manifest declares a Play-restricted permission",
    match: whenPath(isAndroidManifest, (file) => excessPermissions(file.source)),
    examples: FIXTURES.examples["excess-permission"],
    rationale:
      "A Play-restricted permission requires a review justification and is user-visible; a library that merged it in, or a copy-pasted manifest, asks for data the app never reads.",
    fix: "Remove the declaration and check which library's manifest merge brought it in.",
    source: "Google Play policy: permissions and sensitive APIs",
  },
  {
    id: "unverified-app-link",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "React Native Android app links",
    message: "An `http(s)` intent filter is not verified, so another app may claim the link",
    match: whenPath(isAndroidManifest, (file) => unverifiedAppLinks(file.source)),
    examples: FIXTURES.examples["unverified-app-link"],
    rationale:
      "Without `android:autoVerify=\"true\"` Android does not check the host's `assetlinks.json`; any app that declares the same host can receive the deep link first.",
    fix: 'Mark the filter `android:autoVerify="true"` and publish `assetlinks.json` for the host.',
    source: "Android documentation: verify Android App Links",
  },
  {
    id: "release-debug-signing",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "React Native release signing in `android/app/build.gradle`",
    message: "The `release` build type signs with the debug key",
    match: whenPath(isAndroidGradle, (file) => releaseSignedWithDebugKey(file.source)),
    examples: FIXTURES.examples["release-debug-signing"],
    rationale:
      "The debug key is shared by every development machine and is not the upload key the store trusts; such a build cannot be published and cannot receive a signed update.",
    fix: "Sign the release variant with a `signingConfigs.release` keystore whose credentials come from `gradle.properties` or the environment.",
    source: "React Native documentation: publishing to Google Play — signing",
  },
  {
    id: "arbitrary-loads",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "React Native iOS App Transport Security",
    message: "The iOS `Info.plist` disables App Transport Security",
    match: whenPath(isIosInfoPlist, (file) => arbitraryLoads(file.source)),
    examples: FIXTURES.examples["arbitrary-loads"],
    rationale:
      "`NSAllowsArbitraryLoads` turns off the platform's TLS requirement for the whole app, so every library's request may downgrade to cleartext.",
    fix: "Remove the exception and scope any genuine one with `NSExceptionDomains`.",
    source: "Apple documentation: NSAppTransportSecurity",
  },
]

export const REACT_NATIVE_PACK: StackPack = {
  id: "react-native",
  title: "React Native",
  language: "typescript",
  frameworks: ["react-native", "expo"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["react-native", "expo"],
    configFiles: ["metro.config.js", "metro.config.ts", "metro.config.cjs", "app.config.ts", "app.config.js"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "credential storage: Keychain/Keystore versus AsyncStorage",
      "deep links and universal links, including Expo linking config",
      "permission minimisation in the merged Android manifest",
      "release signing, OTA updates and Hermes bundle configuration",
      "navigation and state: stale closures, effect cleanup, remounts",
      "native modules and TurboModules: bridge surface and error paths",
      "offline reconciliation and push delivery",
      "JS-thread work: list virtualization, image sizes, startup",
      "a11y, l10n and app size",
      "privacy: store privacy manifest and data-safety declarations, PII, consent and on-device personal data (152-ФЗ)",
    ],
    idioms: [
      "`AsyncStorage` is plaintext; `react-native-keychain`/`expo-secure-store` is the secure seam",
      "libraries merge their Android permissions into the app manifest",
      "universal links are verified through `assetlinks.json` and the AASA file",
    ],
    contextRecipe: [
      "the session/auth store and the storage module it uses",
      "the API client and its base URL",
      "`android/app/src/main/AndroidManifest.xml` and `android/app/build.gradle`",
      "`ios/*/Info.plist` and the app linking configuration",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "React Native documentation: security, linking, publishing",
  version: VERSION,
}
