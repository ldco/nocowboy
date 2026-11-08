/**
 * Supply-chain checks: typosquatting, lockfile integrity, mutable sources,
 * unpinned base images and unpinned CI actions.
 *
 * Every check is deterministic and offline. A heuristic (typosquatting) is
 * conservative by construction: it requires the same first character and, for
 * distance two, the same last character, so `mime` is not reported as a
 * typosquat of `time`.
 */

import type { AuditFinding } from "../finding"
import { DEPS_RULE_IDS, dependencyFinding, packageEvidence } from "./findings"
import type {
  CiActionReference,
  Dependency,
  DockerImageReference,
  DependencyEcosystem,
} from "./types"

const POPULAR_PACKAGES: Record<DependencyEcosystem, readonly string[]> = {
  npm: [
    "lodash",
    "react",
    "express",
    "axios",
    "chalk",
    "debug",
    "request",
    "moment",
    "uuid",
    "typescript",
    "webpack",
    "eslint",
    "vue",
    "next",
    "tslib",
    "commander",
    "minimist",
    "node-fetch",
    "dotenv",
    "zod",
    "ulid",
  ],
  pip: [
    "requests",
    "numpy",
    "pandas",
    "flask",
    "django",
    "boto3",
    "setuptools",
    "urllib3",
    "six",
    "cryptography",
    "pyyaml",
    "pytest",
    "sqlalchemy",
    "pillow",
    "scipy",
  ],
  go: ["github.com/gin-gonic/gin", "github.com/sirupsen/logrus", "github.com/stretchr/testify"],
  cargo: ["serde", "tokio", "rand", "regex", "clap", "anyhow", "thiserror", "time"],
  gem: ["rails", "rake", "rspec", "bundler", "puma"],
  composer: ["symfony/console", "guzzlehttp/guzzle", "monolog/monolog"],
  nuget: ["newtonsoft.json", "microsoft.extensions.logging", "serde"],
  maven: ["org.springframework:spring-core", "com.google.guava:guava", "junit:junit"],
  gradle: ["com.google.guava:guava", "org.junit.jupiter:junit-jupiter"],
}

/** Levenshtein distance with an early exit above `max`. */
export function editDistance(left: string, right: string, max: number): number {
  if (Math.abs(left.length - right.length) > max) return max + 1
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i++) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= right.length; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
      current[j] = value
      if (value < rowMin) rowMin = value
    }
    if (rowMin > max) return max + 1
    previous = current
  }
  return previous[right.length]
}

export interface TyposquatHit {
  dependency: Dependency
  closest: string
  distance: number
}

/** Find dependencies that are edit-distance neighbors of a popular package. */
export function findTyposquats(
  dependencies: readonly Dependency[],
  popular: Readonly<Record<DependencyEcosystem, readonly string[]>> = POPULAR_PACKAGES,
): TyposquatHit[] {
  const hits: TyposquatHit[] = []
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    const name = dependency.name.trim()
    const lower = name.toLowerCase()
    const key = `${dependency.ecosystem}\u0000${lower}`
    if (seen.has(key)) continue
    seen.add(key)
    const names = popular[dependency.ecosystem]
    if (names.includes(lower)) continue
    const max = lower.length >= 8 ? 2 : 1
    if (max === 2 && lower.length < 5) continue
    let best: { name: string; distance: number } | undefined
    for (const candidate of names) {
      if (candidate[0] !== lower[0]) continue
      const distance = editDistance(lower, candidate, max)
      if (distance === 0 || distance > max) continue
      if (max === 2 && candidate[candidate.length - 1] !== lower[lower.length - 1]) continue
      if (!best || distance < best.distance) best = { name: candidate, distance }
    }
    if (best) hits.push({ dependency, closest: best.name, distance: best.distance })
  }
  return hits
}

const INTEGRITY = /^(?:sha(?:1|256|384|512)-[A-Za-z0-9+/=]+|[a-f0-9]{64})$/i

function registrySource(dependency: Dependency): boolean {
  const source = dependency.source ?? ""
  if (dependency.ecosystem === "npm") return /registry\.npmjs\.org|registry\.yarnpkg\.com/.test(source)
  if (dependency.ecosystem === "cargo") return /crates\.io/.test(source)
  return false
}

function hexCommit(value: string): boolean {
  return /(?:#|\?rev=|@)([a-f0-9]{40})\b/i.test(value)
}

export interface SupplyChainResult {
  findings: AuditFinding[]
}

export function checkIntegrity(dependencies: readonly Dependency[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const byIdentity = new Map<string, Dependency[]>()
  for (const dependency of dependencies) {
    if (dependency.kind !== "lockfile") continue
    const identity = `${dependency.ecosystem}\u0000${dependency.name.toLowerCase()}\u0000${dependency.version}`
    const list = byIdentity.get(identity)
    if (list) list.push(dependency)
    else byIdentity.set(identity, [dependency])
    if (registrySource(dependency) && !dependency.integrity) {
      findings.push(
        dependencyFinding({
          ruleId: DEPS_RULE_IDS.lockfileIntegrity,
          severity: "warning",
          path: dependency.path,
          line: dependency.line,
          symbol: dependency.name,
          message: `lockfile entry ${dependency.name}@${dependency.version} has no integrity hash`,
          evidence: [packageEvidence(dependency), `source: ${dependency.source ?? "unknown"}`],
        }),
      )
    } else if (dependency.integrity && !INTEGRITY.test(dependency.integrity)) {
      findings.push(
        dependencyFinding({
          ruleId: DEPS_RULE_IDS.lockfileIntegrity,
          severity: "error",
          path: dependency.path,
          line: dependency.line,
          symbol: dependency.name,
          message: `lockfile entry ${dependency.name}@${dependency.version} has an invalid integrity hash`,
          evidence: [packageEvidence(dependency), `integrity: ${dependency.integrity}`],
        }),
      )
    }
  }
  for (const list of byIdentity.values()) {
    const hashes = [...new Set(list.map((dependency) => dependency.integrity).filter((value): value is string => Boolean(value)))]
    if (hashes.length < 2) continue
    const first = list[0]
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.lockfileIntegrity,
        severity: "critical",
        path: first.path,
        line: first.line,
        symbol: first.name,
        message: `lockfile integrity mismatch: ${first.name}@${first.version} has ${hashes.length} different hashes`,
        evidence: [`package: ${first.ecosystem}/${first.name}@${first.version}`, `integrity: ${hashes.join(", ")}`],
      }),
    )
  }
  return findings
}

export function checkUnverifiedSources(dependencies: readonly Dependency[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    const source = dependency.source
    if (!source) continue
    const key = `${dependency.name}\u0000${source}`
    if (seen.has(key)) continue
    const insecure = /^http:\/\//i.test(source)
    const git = /^(?:git\+|git:\/\/)|\.git(?:#|$)/i.test(source)
    if (!insecure && !git) continue
    if (git && hexCommit(source)) continue
    seen.add(key)
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.unverifiedSource,
        severity: "warning",
        path: dependency.path,
        line: dependency.line,
        symbol: dependency.name,
        message: `${dependency.name}@${dependency.version} is sourced from a mutable or insecure location: ${source}`,
        evidence: [packageEvidence(dependency), `source: ${source}`, git ? "git source is not pinned to a commit" : "plain HTTP source"],
      }),
    )
  }
  return findings
}

export function checkTyposquats(dependencies: readonly Dependency[]): AuditFinding[] {
  return findTyposquats(dependencies).map((hit) =>
    dependencyFinding({
      ruleId: DEPS_RULE_IDS.typosquat,
      severity: "warning",
      path: hit.dependency.path,
      line: hit.dependency.line,
      symbol: hit.dependency.name,
      message: `possible typosquat: ${hit.dependency.name} is ${hit.distance} edit(s) from popular package ${hit.closest}`,
      evidence: [packageEvidence(hit.dependency), `closest: ${hit.closest}`, `edit-distance: ${hit.distance}`],
    }),
  )
}

const DIGEST = /^sha256:[a-f0-9]{64}$/i

export function checkImages(images: readonly DockerImageReference[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const image of images) {
    const reference = `${image.image}${image.tag ? `:${image.tag}` : ""}${image.digest ? `@${image.digest}` : ""}`
    if (image.digest) {
      if (DIGEST.test(image.digest)) continue
      findings.push(
        dependencyFinding({
          ruleId: DEPS_RULE_IDS.unpinnedImage,
          severity: "warning",
          path: image.path,
          line: image.line,
          symbol: image.image,
          message: `base image has an invalid digest: ${reference}`,
          evidence: [`image: ${reference}`, `digest: ${image.digest}`],
        }),
      )
      continue
    }
    const mutable = image.tag === undefined || image.tag === "" || image.tag.toLowerCase() === "latest"
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.unpinnedImage,
        severity: mutable ? "warning" : "info",
        path: image.path,
        line: image.line,
        symbol: image.image,
        message: mutable
          ? `base image is not pinned to a version: ${reference}`
          : `base image is tag-pinned, not digest-pinned: ${reference}`,
        evidence: [`image: ${reference}`, mutable ? "tag: missing or latest" : "tag: mutable"],
      }),
    )
  }
  return findings
}

export function checkActions(actions: readonly CiActionReference[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const action of actions) {
    const uses = action.uses
    if (uses.startsWith("./") || uses.startsWith("../")) continue
    if (uses.startsWith("docker://")) {
      const reference = uses.slice("docker://".length)
      const at = reference.indexOf("@")
      const digest = at >= 0 ? reference.slice(at + 1) : undefined
      if (digest && DIGEST.test(digest)) continue
      findings.push(
        dependencyFinding({
          ruleId: DEPS_RULE_IDS.unpinnedAction,
          severity: "warning",
          path: action.path,
          line: action.line,
          symbol: uses,
          message: `CI container action is not digest-pinned: ${uses}`,
          evidence: [`uses: ${uses}`, "no sha256 digest"],
        }),
      )
      continue
    }
    const at = uses.lastIndexOf("@")
    const ref = at >= 0 ? uses.slice(at + 1) : ""
    if (/^[a-f0-9]{40}$/i.test(ref)) continue
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.unpinnedAction,
        severity: "warning",
        path: action.path,
        line: action.line,
        symbol: uses,
        message: `CI action is not pinned to a commit SHA: ${uses}`,
        evidence: [`uses: ${uses}`, ref ? `ref: ${ref}` : "ref: missing"],
      }),
    )
  }
  return findings
}

export function checkSupplyChain(
  dependencies: readonly Dependency[],
  images: readonly DockerImageReference[],
  actions: readonly CiActionReference[],
): SupplyChainResult {
  return {
    findings: [
      ...checkIntegrity(dependencies),
      ...checkUnverifiedSources(dependencies),
      ...checkTyposquats(dependencies),
      ...checkImages(images),
      ...checkActions(actions),
    ],
  }
}

export { POPULAR_PACKAGES }
