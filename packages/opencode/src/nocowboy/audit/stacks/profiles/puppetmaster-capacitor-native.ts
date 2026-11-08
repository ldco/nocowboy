/**
 * Capacitor native checks.
 *
 * These need a built native artifact and a device/simulator proof. The profile
 * never claims them clean from static text: an unbuilt tree is `unchecked`, and
 * a built tree is still `check-unproven` until the artifact is exercised.
 */

import type { CapacitorCheck } from "./puppetmaster-capacitor-types"

export function nativeCapacitorChecks(native: { built: boolean; android: boolean; ios: boolean }): CapacitorCheck[] {
  const reason = native.built
    ? "requires a built native artifact and a device/simulator proof, not static text"
    : "native project is not built (no android/ or ios/ files); the check is unchecked, not clean"
  return [
    { id: "cookies-session-service-worker-parity", status: "unchecked", evidence: [reason] },
    { id: "plugin-permissions", status: "unchecked", evidence: [reason] },
    { id: "deep-links", status: "unchecked", evidence: [reason] },
    { id: "secure-storage", status: "unchecked", evidence: [reason] },
    { id: "store-signing", status: "unchecked", evidence: [reason] },
  ]
}
