/**
 * Dependency audit (supply chain).
 *
 * Public surface: parse lockfiles/manifests into one dependency model, match
 * offline advisories, check licenses/outdated/unused/duplicates/peers and
 * supply-chain posture, write a CycloneDX SBOM, and render the deps report
 * section. The default run is offline and deterministic.
 */

export * from "./types"
export * from "./advisories"
export * from "./baseline"
export * from "./duplicates"
export * from "./findings"
export * from "./licenses"
export * from "./online"
export * from "./outdated"
export * from "./parsers"
export * from "./parsers/supply-chain"
export * from "./peers"
export * from "./registry"
export * from "./report"
export * from "./sbom"
export * from "./scan"
export * from "./supply-chain"
export * from "./unused"
