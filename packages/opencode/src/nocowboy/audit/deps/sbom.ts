/**
 * CycloneDX 1.5 JSON writer.
 *
 * The SBOM is a product artifact, not a log: it is deterministic. No clock is
 * read — `metadata.timestamp` is emitted only when the caller supplies one.
 * `serialNumber` is derived from the component set, so two runs over the same
 * lockfiles produce byte-identical output.
 */

import { createHash } from "node:crypto"
import { licenseIds, normalizeLicense } from "./licenses"
import type { Dependency } from "./types"

export interface CycloneDxComponent {
  type: "library" | "application"
  "bom-ref": string
  name: string
  version: string
  purl: string
  licenses?: Array<{ license: { id: string; name: string } } | { expression: string }>
}

export interface CycloneDxBom {
  $schema: string
  bomFormat: "CycloneDX"
  specVersion: "1.5"
  serialNumber: string
  version: number
  metadata: {
    tools?: Array<{ vendor: string; name: string; version: string }>
    component?: CycloneDxComponent
    timestamp?: string
  }
  components: CycloneDxComponent[]
}

export interface SbomOptions {
  /** Root project name for `metadata.component`. */
  name?: string
  /** Root project version for `metadata.component`. */
  version?: string
  /** ISO timestamp; omitted by default so the artifact is reproducible. */
  timestamp?: string
  /** Emit the harness tool entry (default true). */
  tool?: boolean
}

function encode(value: string): string {
  return encodeURIComponent(value)
}

/** Package URL for a dependency. Maven-style coordinates use group/artifact. */
export function purl(dependency: Dependency): string {
  const version = encode(dependency.version)
  const name = dependency.name
  switch (dependency.ecosystem) {
    case "npm": {
      if (!name.startsWith("@")) return `pkg:npm/${name}@${version}`
      const [scope, packageName] = name.slice(1).split("/")
      return scope && packageName
        ? `pkg:npm/%40${encode(scope)}/${encode(packageName)}@${version}`
        : `pkg:npm/${encode(name)}@${version}`
    }
    case "pip":
      return `pkg:pypi/${name.toLowerCase().replace(/_/g, "-")}@${version}`
    case "go":
      return `pkg:golang/${name}@${version}`
    case "cargo":
      return `pkg:cargo/${name}@${version}`
    case "composer":
      return `pkg:composer/${name}@${version}`
    case "gem":
      return `pkg:gem/${name}@${version}`
    case "nuget":
      return `pkg:nuget/${name}@${version}`
    case "maven":
    case "gradle": {
      const parts = name.split(":")
      if (parts.length >= 2) return `pkg:maven/${parts.slice(0, -1).join("/")}/${parts[parts.length - 1]}@${version}`
      return `pkg:maven/${name}@${version}`
    }
  }
}

/** Deterministic UUID-shaped serial derived from the sorted component purls. */
export function serialNumber(components: readonly CycloneDxComponent[]): string {
  const payload = components.map((component) => component["bom-ref"]).sort().join("\n")
  const hex = createHash("sha256").update(payload).digest("hex").slice(0, 32)
  const variant = "8"
  const text = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
  return `urn:uuid:${text}`
}

function component(dependency: Dependency): CycloneDxComponent {
  const ids = dependency.license ? licenseIds(dependency.license) : []
  const licenses = dependency.license
    ? ids.length > 1
      ? [{ expression: dependency.license }]
      : [{ license: { id: normalizeLicense(ids[0] ?? dependency.license), name: dependency.license } }]
    : undefined
  return {
    type: "library",
    "bom-ref": purl(dependency),
    name: dependency.name,
    version: dependency.version,
    purl: purl(dependency),
    ...(licenses ? { licenses } : {}),
  }
}

function uniqueComponents(dependencies: readonly Dependency[]): CycloneDxComponent[] {
  const byRef = new Map<string, CycloneDxComponent>()
  for (const dependency of dependencies) {
    const entry = component(dependency)
    const existing = byRef.get(entry["bom-ref"])
    if (!existing) {
      byRef.set(entry["bom-ref"], entry)
      continue
    }
    if (!existing.licenses && entry.licenses) byRef.set(entry["bom-ref"], entry)
  }
  return [...byRef.values()].sort((left, right) => left["bom-ref"].localeCompare(right["bom-ref"]))
}

export function toCycloneDx(dependencies: readonly Dependency[], options: SbomOptions = {}): CycloneDxBom {
  const components = uniqueComponents(dependencies)
  const name = options.name?.trim() || "project"
  const version = options.version?.trim() || "0.0.0"
  const rootComponent: CycloneDxComponent = {
    type: "application",
    "bom-ref": `pkg:generic/${encode(name)}@${encode(version)}`,
    name,
    version,
    purl: `pkg:generic/${encode(name)}@${encode(version)}`,
  }
  return {
    $schema: "http://cyclonedx.org/schema/bom-1.5.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: serialNumber(components),
    version: 1,
    metadata: {
      ...(options.tool === false
        ? {}
        : { tools: [{ vendor: "NoCowboy", name: "nocowboy audit deps", version: "1.0.0" }] }),
      component: rootComponent,
      ...(options.timestamp ? { timestamp: options.timestamp } : {}),
    },
    components,
  }
}

/** Serialize the SBOM deterministically: sorted components, stable key order. */
export function renderSbom(bom: CycloneDxBom): string {
  return JSON.stringify(bom, null, 2) + "\n"
}
