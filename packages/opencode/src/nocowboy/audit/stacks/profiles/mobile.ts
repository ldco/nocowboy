/**
 * Mobile profile — explicit scaffold.
 *
 * A Capacitor/Flutter/React Native artifact needs secure storage backed by
 * Keychain/Keystore, verified deep links, certificate pinning, a reviewed
 * WebView bridge, permission minimisation, push, offline reconciliation and
 * store privacy disclosure (including 152-ФЗ). The audit has no mobile
 * manifest/binary reader, so the profile reports `unchecked` when detected.
 *
 * Pure: no filesystem.
 */

import { baseName, extensionOf } from "../../contract/domain/source"
import { declaresAny } from "./manifest"
import type { ProfileDefinition } from "./types"

const MOBILE_DEPENDENCIES = [
  "@capacitor/core",
  "@ionic/react",
  "react-native",
  "expo",
  "flutter",
] as const
const MOBILE_BASENAMES = ["capacitor.config.ts", "capacitor.config.json", "pubspec.yaml"] as const
const MOBILE_EXTENSIONS = ["dart"] as const

export const MOBILE_PROFILE: ProfileDefinition = {
  id: "mobile",
  title: "Mobile",
  instantiates: "S as secure storage, deep links and bridge trust; R as offline reconciliation",
  implemented: false,
  scaffoldReason:
    "scaffold: no mobile manifest/binary adapter yet; intended checks are Keychain/Keystore storage, verified deep links, certificate pinning, WebView bridge, permission minimisation, push, offline reconciliation and store privacy/152-ФЗ",
  checks: [],
  detect(files) {
    const evidence: string[] = []
    const dependencies = declaresAny(files, MOBILE_DEPENDENCIES)
    if (dependencies.length > 0) evidence.push(`mobile dependency: ${dependencies.join(", ")}`)
    const configs = files
      .map((file) => baseName(file.path))
      .filter((name) => (MOBILE_BASENAMES as readonly string[]).includes(name))
    if (configs.length > 0) evidence.push(`mobile config: ${configs.join(", ")}`)
    const sources = files
      .filter((file) => (MOBILE_EXTENSIONS as readonly string[]).includes(extensionOf(file.path)))
      .map((file) => file.path)
    if (sources.length > 0) evidence.push(`mobile source: ${sources.slice(0, 3).join(", ")}`)
    return { detected: evidence.length > 0, evidence }
  },
  scan() {
    return { findings: [], files: 0, ranChecks: [] }
  },
}
