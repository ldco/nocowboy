/**
 * Library / SDK profile — explicit scaffold.
 *
 * The public surface of a library (semver discipline, API-surface drift, no
 * global state, error contracts) needs an exported-symbol differ and a resolver
 * the audit does not yet run per package. Until that adapter exists the profile
 * is detected honestly and reported `unchecked`; it never claims compliance.
 *
 * Pure: no filesystem.
 */

import { readManifests } from "./manifest"
import type { ProfileDefinition } from "./types"

export const LIBRARY_PROFILE: ProfileDefinition = {
  id: "library",
  title: "Library / SDK",
  instantiates: "I as a stable public surface; S as supply-chain and error contracts",
  implemented: false,
  scaffoldReason:
    "scaffold: no API-surface/semver differ yet; intended checks are exported-symbol drift, semver on a breaking change, global mutable state, error-contract shape and supply chain",
  checks: [],
  detect(files) {
    const manifests = readManifests(files).filter((manifest) => manifest.library && !manifest.bin)
    return {
      detected: manifests.length > 0,
      evidence: manifests.map((manifest) => `library manifest: ${manifest.path}`),
    }
  },
  scan() {
    return { findings: [], files: 0, ranChecks: [] }
  },
}
