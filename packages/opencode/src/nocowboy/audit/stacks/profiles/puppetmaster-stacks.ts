/**
 * PuppetMaster 4 stack packs and rulebook presence.
 *
 * A stack pack records the toolchain the project declares: SvelteKit 2 /
 * Svelte 5 runes / Vite 7 / Tailwind 4, Node 26, SQLite/libSQL, Postgres
 * (planned tier), Drizzle, Traefik, Docker, Ansible and the opt-in Capacitor
 * shell. A different major is `drift`, not a silent pass. These are
 * declarations for the report, not findings: the project's native gates remain
 * the source of truth for versions.
 *
 * Pure: reads the in-memory file set.
 */

import { baseName, normalizePath, type SourceFile } from "../../contract/domain/source"
import { rootManifest } from "./manifest"
import { PM4_AGENTS_PATH, PM4_RULEBOOK_PATH } from "./puppetmaster-rules"

export interface StackPack {
  id: string
  title: string
  status: "detected" | "drift" | "planned" | "absent"
  evidence: string[]
}

export interface PuppetMasterRulebookReport {
  path: string
  present: boolean
  agentsPath: string
  agentsPresent: boolean
}

const CAPACITOR_NAMES = ["capacitor.config.json", "capacitor.config.ts", "capacitor.config.js", "capacitor.config.mjs"]

function majorOf(version: string | undefined): number | undefined {
  const match = version?.match(/(\d+)/)
  return match ? Number(match[1]) : undefined
}

function dependencyPack(
  manifest: ReturnType<typeof rootManifest>,
  options: { id: string; title: string; name: string; major?: number; required: boolean; planned?: boolean },
): StackPack {
  const declared = manifest?.dependencies.has(options.name) === true
  const version = manifest?.versions.get(options.name)
  if (!declared) {
    const status: StackPack["status"] = options.planned ? "planned" : options.required ? "drift" : "absent"
    return {
      id: options.id,
      title: options.title,
      status,
      evidence: [options.planned ? `${options.name} is a planned tier` : `${options.name} is not declared`],
    }
  }
  const major = majorOf(version)
  const drifted = options.major !== undefined && major !== undefined && major !== options.major
  return {
    id: options.id,
    title: options.title,
    status: drifted ? "drift" : "detected",
    evidence: [`${options.name}@${version ?? "declared"}`],
  }
}

function nodePack(manifest: ReturnType<typeof rootManifest>): StackPack {
  if (!manifest?.enginesNode) {
    return { id: "node26", title: "Node 26", status: "drift", evidence: ["engines.node is not declared"] }
  }
  const major = majorOf(manifest.enginesNode)
  return {
    id: "node26",
    title: "Node 26",
    status: major === 26 ? "detected" : "drift",
    evidence: [`engines.node=${manifest.enginesNode}`],
  }
}

function pathPack(files: readonly SourceFile[], id: string, title: string, matches: (path: string, source: string) => boolean): StackPack {
  const hits = files.filter((file) => matches(normalizePath(file.path), file.source)).map((file) => normalizePath(file.path))
  return hits.length > 0
    ? { id, title, status: "detected", evidence: [hits.slice(0, 3).join(", ")] }
    : { id, title, status: "absent", evidence: ["no declaring file in the scan"] }
}

/** Declared stack packs for the report; drift is visible, never silently clean. */
export function detectStackPacks(files: readonly SourceFile[]): StackPack[] {
  const manifest = rootManifest(files)
  const capacitorConfig = files.some((file) => CAPACITOR_NAMES.includes(baseName(file.path)))
  const native = files.some((file) => {
    const path = normalizePath(file.path)
    return path.startsWith("android/") || path.startsWith("ios/")
  })
  return [
    dependencyPack(manifest, { id: "svelte5", title: "Svelte 5 runes", name: "svelte", major: 5, required: true }),
    dependencyPack(manifest, { id: "sveltekit2", title: "SvelteKit 2", name: "@sveltejs/kit", major: 2, required: true }),
    dependencyPack(manifest, { id: "vite7", title: "Vite 7", name: "vite", major: 7, required: true }),
    dependencyPack(manifest, { id: "tailwind4", title: "Tailwind 4", name: "tailwindcss", major: 4, required: true }),
    nodePack(manifest),
    dependencyPack(manifest, { id: "libsql", title: "SQLite/libSQL", name: "@libsql/client", required: true }),
    dependencyPack(manifest, { id: "drizzle", title: "Drizzle", name: "drizzle-orm", required: true }),
    dependencyPack(manifest, { id: "postgres", title: "Postgres (planned tier)", name: "pg", required: false, planned: true }),
    pathPack(files, "docker", "Docker", (path) => baseName(path) === "Dockerfile" || /^(docker-)?compose\.ya?ml$/.test(baseName(path))),
    pathPack(files, "traefik", "Traefik labels", (path, source) => /^traefik\.(ya?ml|toml)$/.test(baseName(path)) || (/compose\.ya?ml$/.test(path) && /traefik/i.test(source))),
    pathPack(files, "ansible", "Ansible", (path) => path.startsWith("ansible/") || path.includes("/ansible/")),
    capacitorConfig || native
      ? { id: "capacitor", title: "Capacitor shell (opt-in)", status: "detected", evidence: [capacitorConfig ? "capacitor config" : "native project tree"] }
      : { id: "capacitor", title: "Capacitor shell (opt-in)", status: "absent", evidence: ["not enabled"] },
  ]
}

/** Rulebook presence: the canonical files are read, never copied. */
export function scanRulebook(files: readonly SourceFile[]): PuppetMasterRulebookReport {
  const paths = new Set(files.map((file) => normalizePath(file.path)))
  return {
    path: PM4_RULEBOOK_PATH,
    present: paths.has(PM4_RULEBOOK_PATH),
    agentsPath: PM4_AGENTS_PATH,
    agentsPresent: paths.has(PM4_AGENTS_PATH),
  }
}

/** Files the profile actually reads, for the coverage row. */
export function puppetMasterFileCount(files: readonly SourceFile[]): number {
  return files.filter((file) => {
    const path = normalizePath(file.path)
    return (
      baseName(path) === "package.json" ||
      CAPACITOR_NAMES.includes(baseName(path)) ||
      [
        "svelte.config.js",
        "svelte.config.ts",
        "drizzle.config.ts",
        "drizzle.config.js",
        "nocowboy.json",
        "nocowboy.jsonc",
        "opencode.json",
        "opencode.jsonc",
        "Dockerfile",
        "docker-compose.yml",
        "docker-compose.yaml",
        "compose.yml",
        "compose.yaml",
        "traefik.yml",
        "traefik.yaml",
        "traefik.toml",
      ].includes(baseName(path)) ||
      path.startsWith("ansible/") ||
      path.includes("/ansible/") ||
      path.startsWith("android/") ||
      path.startsWith("ios/")
    )
  }).length
}
