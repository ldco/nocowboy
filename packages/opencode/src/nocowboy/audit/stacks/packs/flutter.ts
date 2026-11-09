/**
 * Flutter StackPack.
 *
 * Flutter's Dart code is audited by the language packs; this pack covers what
 * the framework adds and the language packs cannot see — where a credential is
 * stored, which host the HTTP client calls, and the three native declarations
 * that decide permissions, app links and release signing.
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

import FIXTURES from "./fixtures/flutter.json"

const VERSION = "1.0.0"

const DART = /\.dart$/
const SHARED_PREFERENCES = /\bSharedPreferences\b/

const RULES: StackRule[] = [
  {
    id: "insecure-token-storage",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Flutter credential storage on `SharedPreferences`",
    message: "A credential is stored in `SharedPreferences`, which is plaintext on disk and in backups",
    match: whenPath((path) => DART.test(path), (file) => credentialInPlaintext(file.source, SHARED_PREFERENCES)),
    examples: FIXTURES.examples["insecure-token-storage"],
    rationale:
      "`SharedPreferences` is an XML file in the app's data directory; on a rooted device, in an unencrypted backup or through a debug build it is readable, and a stolen refresh token is a stolen session.",
    fix: "Store the credential in `flutter_secure_storage` (Keychain/Keystore) and keep only non-secret preferences in `SharedPreferences`.",
    source: "Flutter security: storing credentials — flutter_secure_storage",
  },
  {
    id: "cleartext-http",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Flutter HTTP client base URL",
    message: "The Dart client calls an `http://` URL, so the request crosses the network in cleartext",
    match: whenPath((path) => DART.test(path), (file) => cleartextHttpLiteral(file.source)),
    examples: FIXTURES.examples["cleartext-http"],
    rationale:
      "A cleartext URL bypasses TLS entirely; Android blocks it by default on API 28+, so the call fails in release while it works in the debug build that allowed it.",
    fix: "Call the `https` endpoint and delete the cleartext exception from the Android network security config.",
    source: "Flutter documentation: network policy and cleartext traffic",
  },
  {
    id: "excess-permission",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Flutter Android manifest permissions",
    message: "The Android manifest declares a Play-restricted permission",
    match: whenPath(isAndroidManifest, (file) => excessPermissions(file.source)),
    examples: FIXTURES.examples["excess-permission"],
    rationale:
      "A Play-restricted permission requires a review justification and is visible to the user; a plugin that merged it in, or a copy-pasted manifest, asks for data the app never reads.",
    fix: "Remove the declaration and check which plugin's manifest merge brought it in.",
    source: "Google Play policy: permissions and sensitive APIs",
  },
  {
    id: "unverified-app-link",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Flutter Android app links",
    message: "An `http(s)` intent filter is not verified, so another app may claim the link",
    match: whenPath(isAndroidManifest, (file) => unverifiedAppLinks(file.source)),
    examples: FIXTURES.examples["unverified-app-link"],
    rationale:
      "Without `android:autoVerify=\"true\"` Android does not check the host's `assetlinks.json`; any app that installs first and declares the same host receives the deep link and its token.",
    fix: 'Mark the filter `android:autoVerify="true"` and publish `assetlinks.json` for the host.',
    source: "Android documentation: verify Android App Links",
  },
  {
    id: "release-debug-signing",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Flutter release signing in `android/app/build.gradle`",
    message: "The `release` build type signs with the debug key",
    match: whenPath(isAndroidGradle, (file) => releaseSignedWithDebugKey(file.source)),
    examples: FIXTURES.examples["release-debug-signing"],
    rationale:
      "A debug signing key is shared by every development machine and is not the upload key the store trusts; a build signed with it cannot be published and, if side-loaded, cannot receive the signed update.",
    fix: "Sign the release variant with a `signingConfigs.release` keystore whose credentials come from `key.properties`.",
    source: "Flutter documentation: build and release an Android app — signing",
  },
  {
    id: "arbitrary-loads",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "Flutter iOS App Transport Security",
    message: "The iOS `Info.plist` disables App Transport Security",
    match: whenPath(isIosInfoPlist, (file) => arbitraryLoads(file.source)),
    examples: FIXTURES.examples["arbitrary-loads"],
    rationale:
      "`NSAllowsArbitraryLoads` turns off the platform's TLS requirement for the whole app, so every plugin's request may downgrade to cleartext.",
    fix: "Remove the exception and, when one host genuinely cannot serve TLS, scope a per-domain exception with `NSExceptionDomains`.",
    source: "Apple documentation: NSAppTransportSecurity",
  },
]

export const FLUTTER_PACK: StackPack = {
  id: "flutter",
  title: "Flutter",
  language: "dart",
  frameworks: ["flutter"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: [],
    configFiles: ["pubspec.yaml"],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "credential storage: secure storage versus shared preferences and files",
      "deep links and app links on both platforms",
      "permission minimisation in the merged Android manifest",
      "release signing, flavours and build reproducibility",
      "widget state and platform channels: lifecycle, disposal, error paths",
      "offline reconciliation and push delivery",
      "jank, a11y, l10n and app size",
      "privacy: store privacy manifest and data-safety declarations, PII, consent and on-device personal data (152-ФЗ)",
    ],
    idioms: [
      "`flutter_secure_storage` is the Keychain/Keystore seam",
      "plugins merge their Android permissions into the app manifest",
      "app links are verified through `assetlinks.json` and `apple-app-site-association`",
    ],
    contextRecipe: [
      "the session/auth service and its storage dependency",
      "the API client and its base URL",
      "`android/app/src/main/AndroidManifest.xml` and `android/app/build.gradle`",
      "`ios/Runner/Info.plist`",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "Flutter documentation: security, app links, Android signing",
  version: VERSION,
}
