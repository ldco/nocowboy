/**
 * Framework-manifest signals for StackPack detection (1.26).
 *
 * The asset scan records which stacks the tree declares, but does not act on
 * them yet. Keeping this as data (path → stack, dependency → stack) is what
 * lets the next release select a pack without a second manifest walk.
 */

import { basename } from "node:path"

const CONFIG_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["next.config.", "nextjs"],
  ["svelte.config.", "svelte"],
  ["nuxt.config.", "nuxt"],
  ["vite.config.", "vite"],
  ["astro.config.", "astro"],
  ["remix.config.", "remix"],
]

const MANIFEST_STACKS: Readonly<Record<string, string>> = {
  "pyproject.toml": "python",
  "go.mod": "go",
  "cargo.toml": "rust",
  "pom.xml": "java",
  "build.gradle": "java",
  "build.gradle.kts": "java",
  "composer.json": "php",
  gemfile: "ruby",
}

const PACKAGE_STACKS: ReadonlyArray<readonly [string, string]> = [
  ["nextjs", '"next"\\s*:'],
  ["svelte", '"svelte"\\s*:'],
  ["nuxt", '"nuxt"\\s*:'],
  ["vite", '"vite"\\s*:'],
  ["astro", '"astro"\\s*:'],
  ["remix", '"@remix-run\\/'],
]

function stackFromName(base: string): string[] {
  for (const [prefix, stack] of CONFIG_PREFIXES) if (base.startsWith(prefix)) return [stack]
  const mapped = MANIFEST_STACKS[base]
  if (mapped) return [mapped]
  if (base.endsWith(".csproj")) return ["dotnet"]
  return []
}

function stackFromPackageJson(source: string): string[] {
  return PACKAGE_STACKS.filter(([, pattern]) => new RegExp(pattern).test(source)).map(([stack]) => stack)
}

export function stackFromManifest(path: string, source: string): string[] {
  const base = basename(path).toLowerCase()
  if (base === "package.json") return stackFromPackageJson(source)
  return stackFromName(base)
}

const STACK_MANIFEST_NAMES: ReadonlySet<string> = new Set([
  "package.json",
  "pyproject.toml",
  "go.mod",
  "cargo.toml",
  "pom.xml",
  "composer.json",
  "gemfile",
  "build.gradle",
  "build.gradle.kts",
])

export function isStackManifestPath(path: string): boolean {
  const base = basename(path).toLowerCase()
  return STACK_MANIFEST_NAMES.has(base) || base.endsWith(".csproj") || CONFIG_PREFIXES.some(([prefix]) => base.startsWith(prefix))
}
