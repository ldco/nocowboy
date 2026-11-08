/**
 * PuppetMaster 4 detection.
 *
 * `src/project/pm.config.ts` and the ModuleManifest are unique markers; a fork
 * that renamed the package is detected from the SvelteKit + Drizzle +
 * PM4-infrastructure fingerprint. A lone `svelte.config.js` is not PM4 and must
 * not activate the profile.
 *
 * Pure: reads the in-memory file set.
 */

import { baseName, normalizePath, type SourceFile } from "../../contract/domain/source"
import type { ProfileDetection } from "./types"

const PM4_MARKERS = ["src/project/pm.config.ts", "src/lib/config/modules.ts"] as const
const PM4_PACKAGE_NAME = "puppetmaster-4"
const SVELTE_CONFIGS = ["svelte.config.js", "svelte.config.ts"]
const DRIZZLE_CONFIGS = ["drizzle.config.ts", "drizzle.config.js"]

function hasAnyPath(paths: ReadonlySet<string>, names: readonly string[]): boolean {
  return names.some((name) => paths.has(name))
}

function hasPathPrefix(paths: ReadonlySet<string>, prefix: string): boolean {
  return [...paths].some((path) => path.startsWith(prefix) || path.includes(`/${prefix}`))
}

function packageIsPuppetMaster(files: readonly SourceFile[]): boolean {
  for (const file of files) {
    if (baseName(file.path) !== "package.json") continue
    try {
      const parsed: unknown = JSON.parse(file.source)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if ((parsed as Record<string, unknown>).name === PM4_PACKAGE_NAME) return true
      }
    } catch {
      // An unreadable manifest cannot prove the package name; detection falls
      // through to the file markers and the stack fingerprint.
    }
  }
  return false
}

/** Why this file set is a PM4 project; empty evidence means not detected. */
export function detectPuppetMaster(files: readonly SourceFile[]): ProfileDetection {
  const paths = new Set(files.map((file) => normalizePath(file.path)))
  const markers = PM4_MARKERS.filter((marker) => paths.has(marker))
  const packageName = packageIsPuppetMaster(files)
  const svelte = hasAnyPath(paths, SVELTE_CONFIGS)
  const drizzle = hasAnyPath(paths, DRIZZLE_CONFIGS)
  const traefik = [...paths].some((path) => /(?:^|\/)traefik\.(?:ya?ml|toml)$/.test(path)) || files.some((file) => /compose\.ya?ml$/.test(file.path) && /traefik/i.test(file.source))
  const ansible = hasPathPrefix(paths, "ansible/")
  const capacitor = [...paths].some((path) => /(?:^|\/)capacitor\.config\.(?:json|ts|js|mjs)$/.test(path))
  const native = hasPathPrefix(paths, "android/") || hasPathPrefix(paths, "ios/")
  const fingerprint = svelte && drizzle && (traefik || ansible || capacitor || native)
  if (markers.length === 0 && !packageName && !fingerprint) return { detected: false, evidence: [] }
  const evidence: string[] = []
  if (markers.length > 0) evidence.push(`PM4 marker: ${markers.join(", ")}`)
  if (packageName) evidence.push(`package name: ${PM4_PACKAGE_NAME}`)
  if (fingerprint) {
    evidence.push(
      `stack fingerprint: SvelteKit + Drizzle + ${[traefik ? "Traefik" : "", ansible ? "Ansible" : "", capacitor ? "Capacitor" : "", native ? "native tree" : ""]
        .filter(Boolean)
        .join("/")}`,
    )
  }
  return { detected: true, evidence }
}
