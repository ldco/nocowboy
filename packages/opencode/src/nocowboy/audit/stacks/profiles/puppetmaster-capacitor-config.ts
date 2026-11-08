/**
 * Capacitor config reader for the PuppetMaster 4 profile.
 *
 * JSON and TypeScript configs are read structurally: JSON is parsed, TS is
 * matched for the declared literals. A malformed config yields no declarations
 * (the checks report them unchecked) rather than a guess.
 *
 * Pure: reads the in-memory file set.
 */

import { baseName, normalizePath, type SourceFile } from "../../contract/domain/source"

export const CAPACITOR_CONFIG_NAMES = [
  "capacitor.config.json",
  "capacitor.config.ts",
  "capacitor.config.js",
  "capacitor.config.mjs",
] as const

export interface CapacitorConfig {
  path: string
  source: string
  appId?: string
  webDir?: string
  androidScheme?: string
  allowMixedContent?: boolean
  /** JSON config that could not be parsed: no literal may be asserted. */
  parseError?: boolean
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function readJsonConfig(file: SourceFile): CapacitorConfig | undefined {
  try {
    const parsed: unknown = JSON.parse(file.source)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    const server = record.server
    const serverRecord = server && typeof server === "object" && !Array.isArray(server) ? (server as Record<string, unknown>) : {}
    const appId = asString(record.appId)
    const webDir = asString(record.webDir)
    const androidScheme = asString(serverRecord.androidScheme)
    const allowMixedContent = asBoolean(serverRecord.allowMixedContent)
    return {
      path: normalizePath(file.path),
      source: file.source,
      ...(appId ? { appId } : {}),
      ...(webDir ? { webDir } : {}),
      ...(androidScheme ? { androidScheme } : {}),
      ...(allowMixedContent !== undefined ? { allowMixedContent } : {}),
    }
  } catch {
    // A malformed JSON config has no declarations to check; it is reported
    // unchecked rather than guessed.
    return undefined
  }
}

function firstGroup(source: string, pattern: RegExp): string | undefined {
  return source.match(pattern)?.[1]?.trim() || undefined
}

function readTextConfig(file: SourceFile): CapacitorConfig {
  const source = file.source
  const mixed = firstGroup(source, /allowMixedContent\s*:\s*(true|false)/)
  const appId = firstGroup(source, /appId\s*:\s*["']([^"']+)["']/)
  const webDir = firstGroup(source, /webDir\s*:\s*["']([^"']+)["']/)
  const androidScheme = firstGroup(source, /androidScheme\s*:\s*["']([^"']+)["']/)
  return {
    path: normalizePath(file.path),
    source,
    ...(appId ? { appId } : {}),
    ...(webDir ? { webDir } : {}),
    ...(androidScheme ? { androidScheme } : {}),
    ...(mixed ? { allowMixedContent: mixed === "true" } : {}),
  }
}

export function readCapacitorConfig(files: readonly SourceFile[]): CapacitorConfig | undefined {
  const candidates = files.filter((file) => (CAPACITOR_CONFIG_NAMES as readonly string[]).includes(baseName(file.path)))
  const file = candidates.sort((left, right) => baseName(left.path).localeCompare(baseName(right.path)))[0]
  if (!file) return undefined
  if (baseName(file.path).endsWith(".json")) {
    return readJsonConfig(file) ?? { path: normalizePath(file.path), source: file.source, parseError: true }
  }
  return readTextConfig(file)
}

export function nativeTree(files: readonly SourceFile[]): { built: boolean; android: boolean; ios: boolean } {
  const android = files.some((file) => normalizePath(file.path).startsWith("android/"))
  const ios = files.some((file) => normalizePath(file.path).startsWith("ios/"))
  return { built: android || ios, android, ios }
}
