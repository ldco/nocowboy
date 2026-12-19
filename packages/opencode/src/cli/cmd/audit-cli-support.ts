import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

export function resolveRoot(value: string | undefined): string {
  if (value && value.trim()) return value
  let current = process.cwd()
  while (true) {
    if (existsSync(join(current, "docs", "roadmap.json"))) return current
    const parent = dirname(current)
    if (parent === current) return process.cwd()
    current = parent
  }
}

export function resolvePath(root: string, value: string): string {
  return value.startsWith("/") ? value : join(root, value)
}

export function resolveBaseline(root: string, value: string | undefined): string | undefined {
  if (!value || !value.trim()) return undefined
  return resolvePath(root, value)
}

export function parseChanged(value: string | undefined): string[] | undefined {
  return value ? value.split(",").map((item) => item.trim()).filter(Boolean) : undefined
}

export function parseJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf-8"))
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
