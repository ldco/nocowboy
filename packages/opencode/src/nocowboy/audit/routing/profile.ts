/**
 * ProjectProfile: what this repository is made of.
 *
 * Detection is deterministic and evidence-based. A stack comes from the
 * StackPack detector, a module from a package manifest, a language from the
 * file extension, and infrastructure from a canonical file name. Nothing is
 * guessed: a profile says `infra: []` when the tree has no Dockerfile, instead
 * of assuming a container.
 *
 * The profile is the input to the routing matrix. It never chooses what to
 * audit by itself — it only answers "which modules, stacks and infrastructure
 * exist here".
 */

import { createHash } from "node:crypto"
import { fileLanguage } from "../languages/detect"
import { readPackageManifests, type PackageManifest } from "../stacks/manifest"
import type { DetectedStack, StackSource } from "../stacks/types"
import { domainsForPath, type AuditDomainId } from "./domains"

export interface ProjectModule {
  /** Package name from its manifest, or the directory basename, or `root`. */
  name: string
  /** Repository-relative package root; "" is the repository root. */
  root: string
  /** Manifest path the module was detected from, when it has one. */
  manifest?: string
  /** Detected stack ids inside this module, sorted. */
  stacks: string[]
  /** Detected frameworks inside this module, sorted. */
  frameworks: string[]
  /** Languages present in the module, sorted. */
  languages: string[]
}

export interface ProjectInfra {
  id: string
  title: string
  category: "container" | "ci" | "iac" | "proxy" | "orchestration" | "config"
  /** Files proving the detection, bounded. */
  files: string[]
}

export interface ProjectProfile {
  modules: ProjectModule[]
  stacks: DetectedStack[]
  frameworks: string[]
  languages: string[]
  infra: ProjectInfra[]
  /** Domains that apply anywhere in this project, sorted. */
  domains: AuditDomainId[]
  /** Stable SHA-256 of the profile; no paths outside the repository, no clock. */
  hash: string
}

export interface BuildProjectProfileInput {
  /** Every path in the audit scope. */
  paths: readonly string[]
  /** Detected stacks (the StackPack pass already did the work). */
  stacks: readonly DetectedStack[]
  /** Manifest sources, for module roots and package names. */
  manifests?: readonly StackSource[]
}

const INFRA_RULES: ReadonlyArray<{ id: string; title: string; category: ProjectInfra["category"]; test: (path: string) => boolean }> = [
  {
    id: "docker",
    title: "Docker",
    category: "container",
    test: (path) => /(^|\/)(?:Dockerfile[^/]*|[^/]+\.dockerfile)$/i.test(path) || /(^|\/)docker-compose[^/]*\.ya?ml$/i.test(path),
  },
  { id: "ci", title: "CI workflows", category: "ci", test: (path) => /^\.github\/workflows\/.+\.ya?ml$/i.test(path) },
  {
    id: "ansible",
    title: "Ansible",
    category: "iac",
    test: (path) => /(^|\/)(?:ansible\.cfg|playbook[^/]*\.ya?ml)$/i.test(path) || /\/(?:roles|group_vars|host_vars)\//.test(path),
  },
  { id: "terraform", title: "Terraform", category: "iac", test: (path) => /\.(?:tf|tfvars)$/i.test(path) },
  {
    id: "kubernetes",
    title: "Kubernetes",
    category: "orchestration",
    test: (path) => /(^|\/)(?:k8s|kubernetes|helm|charts)\//i.test(path) || /(^|\/)(?:Chart\.yaml|kustomization\.ya?ml)$/i.test(path),
  },
  {
    id: "traefik",
    title: "Traefik",
    category: "proxy",
    test: (path) => /(^|\/)traefik\.(?:ya?ml|toml)$/i.test(path),
  },
  { id: "nginx", title: "Nginx", category: "proxy", test: (path) => /(^|\/)[^/]*nginx[^/]*\.conf$/i.test(path) },
  { id: "caddy", title: "Caddy", category: "proxy", test: (path) => /(^|\/)Caddyfile[^/]*$/i.test(path) },
  { id: "env", title: "Environment configuration", category: "config", test: (path) => /(^|\/)\.env[^/]*$/i.test(path) },
]

function toPosix(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

function moduleName(manifest: PackageManifest | undefined, root: string, sources: ReadonlyMap<string, string>): string {
  if (manifest) {
    const source = sources.get(manifest.path)
    if (source) {
      try {
        const parsed = JSON.parse(source) as { name?: unknown }
        if (typeof parsed.name === "string" && parsed.name.trim()) return parsed.name.trim()
      } catch {
        // A manifest that cannot be parsed still defines a root; its name falls
        // back to the directory, never to an invented package name.
      }
    }
  }
  if (root === "") return "root"
  return basename(root) || "root"
}

/** The module with the longest root that contains `path`. */
export function moduleRootFor(path: string, roots: readonly string[]): string | undefined {
  const normalized = toPosix(path)
  let best: string | undefined
  for (const root of roots) {
    if (root === "") continue
    if (normalized === root || normalized.startsWith(`${root}/`)) {
      if (best === undefined || root.length > best.length) best = root
    }
  }
  return best ?? (roots.includes("") ? "" : undefined)
}

function buildModules(input: BuildProjectProfileInput): ProjectModule[] {
  const sources = new Map((input.manifests ?? []).map((manifest) => [toPosix(manifest.path), manifest.source]))
  const manifests = readPackageManifests(input.manifests ?? [])
  const roots = new Set(manifests.map((manifest) => manifest.root))
  const paths = input.paths.map(toPosix).filter(Boolean)
  if (paths.some((path) => moduleRootFor(path, [...roots]) === undefined)) roots.add("")
  if (roots.size === 0) roots.add("")

  const modules: ProjectModule[] = []
  const allRoots = [...roots].sort((left, right) => left.localeCompare(right))
  for (const root of allRoots) {
    const manifest = manifests.find((entry) => entry.root === root)
    const modulePaths = paths.filter((path) => moduleRootFor(path, allRoots) === root)
    const stacks = input.stacks.filter((stack) => stack.packageRoot === root)
    const languages = new Set<string>()
    for (const path of modulePaths) {
      const language = fileLanguage(path)?.language
      if (language) languages.add(language)
    }
    modules.push({
      name: moduleName(manifest, root, sources),
      root,
      ...(manifest ? { manifest: manifest.path } : {}),
      stacks: [...new Set(stacks.map((stack) => stack.id))].sort(),
      frameworks: [...new Set(stacks.flatMap((stack) => stack.frameworks))].sort(),
      languages: [...languages].sort(),
    })
  }
  return modules
}

/** Build the profile from paths, detected stacks and manifest sources. */
export function buildProjectProfile(input: BuildProjectProfileInput): ProjectProfile {
  const paths = input.paths.map(toPosix).filter(Boolean)
  const modules = buildModules(input)
  const infra: ProjectInfra[] = []
  for (const rule of INFRA_RULES) {
    const files = paths.filter((path) => rule.test(path)).sort()
    if (files.length === 0) continue
    infra.push({ id: rule.id, title: rule.title, category: rule.category, files: files.slice(0, 20) })
  }
  const domains = new Set<AuditDomainId>()
  const stackRoots = new Set(input.stacks.map((stack) => stack.packageRoot))
  for (const path of paths) {
    const root = moduleRootFor(path, modules.map((module) => module.root))
    const hasStack = root !== undefined && stackRoots.has(root)
    for (const domain of domainsForPath(path, hasStack)) domains.add(domain)
  }
  const languages = [...new Set(paths.map((path) => fileLanguage(path)?.language).filter((value): value is string => !!value))].sort()
  const profile: Omit<ProjectProfile, "hash"> = {
    modules,
    stacks: [...input.stacks].sort((left, right) => left.packageRoot.localeCompare(right.packageRoot) || left.id.localeCompare(right.id)),
    frameworks: [...new Set(input.stacks.flatMap((stack) => stack.frameworks))].sort(),
    languages,
    infra: infra.sort((left, right) => left.id.localeCompare(right.id)),
    domains: [...domains].sort(),
  }
  return { ...profile, hash: projectProfileHash(profile) }
}

export function projectProfileHash(profile: Omit<ProjectProfile, "hash">): string {
  const payload = {
    modules: profile.modules,
    stacks: profile.stacks,
    frameworks: profile.frameworks,
    languages: profile.languages,
    infra: profile.infra,
    domains: profile.domains,
  }
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}

/** Stack/module inputs for the requirements extractor. */
export function profileRequirementInputs(profile: ProjectProfile): {
  stacks: { id: string; title: string; root: string }[]
  modules: { name: string; root: string }[]
} {
  return {
    stacks: profile.stacks.map((stack) => ({ id: stack.id, title: stack.title, root: stack.packageRoot })),
    modules: profile.modules.map((module) => ({ name: module.name, root: module.root })),
  }
}
