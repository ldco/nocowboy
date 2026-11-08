/**
 * Dependency-audit rules in the versioned audit catalog.
 *
 * The catalog is the single place `nocowboy audit rules` reads. Dependency
 * rules live under the language-independent `dependency` language so a
 * lockfile finding is not mislabeled as JSON/YAML source code.
 */

import type { FindingDetector } from "../finding"
import { DEPS_LANGUAGE, DEPS_RULE_IDS, DEPS_RULE_VERSION } from "./findings"

/**
 * Structural copy of the audit rule contract. Keeping the type local avoids a
 * module cycle: the core registry imports this catalog, so this file must not
 * import the registry back.
 */
interface DependencyAuditRule {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

const scope = "lockfiles, manifests, Dockerfiles, CI workflows"

function rule(id: string, description: string): DependencyAuditRule {
  return {
    language: DEPS_LANGUAGE,
    id,
    version: DEPS_RULE_VERSION,
    scope: `${scope}: ${description}`,
    detector: "deterministic",
    autofixable: false,
  }
}

export const DEPS_RULES: readonly DependencyAuditRule[] = [
  rule(DEPS_RULE_IDS.cve, "known advisory affects a resolved version"),
  rule(DEPS_RULE_IDS.license, "license forbidden or incompatible with policy"),
  rule(DEPS_RULE_IDS.outdated, "dependency older than the bundled latest-version snapshot"),
  rule(DEPS_RULE_IDS.unused, "direct dependency not imported by any source file"),
  rule(DEPS_RULE_IDS.duplicate, "same package resolved to several versions"),
  rule(DEPS_RULE_IDS.peerConflict, "installed version violates a peer range"),
  rule(DEPS_RULE_IDS.lockfileIntegrity, "lockfile entry lacks or duplicates integrity"),
  rule(DEPS_RULE_IDS.typosquat, "package name is an edit-distance neighbor of a popular package"),
  rule(DEPS_RULE_IDS.unverifiedSource, "dependency source is mutable or unverifiable"),
  rule(DEPS_RULE_IDS.unpinnedImage, "container base image is not pinned"),
  rule(DEPS_RULE_IDS.unpinnedAction, "CI action is not pinned to a commit SHA"),
]
