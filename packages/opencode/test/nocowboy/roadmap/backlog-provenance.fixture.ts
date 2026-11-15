// Fixture for the backlog-provenance suites: a throwaway tree per case.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const roots: string[] = []

export interface FixtureFeature {
  id: string
  status: string
  version?: string
  source?: string
}

export function fixture(input: {
  features?: FixtureFeature[]
  finished?: FixtureFeature[]
  files?: string[]
  versions?: Array<{ tag: string; description?: string }>
} = {}): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-backlog-provenance-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(
    join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: input.versions ?? [], features: input.features ?? [] }, null, 2) + "\n",
  )
  writeFileSync(
    join(root, "docs", "roadmap-finished.json"),
    JSON.stringify({ versions: [], features: input.finished ?? [] }, null, 2) + "\n",
  )
  for (const rel of input.files ?? []) {
    const file = join(root, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, "# ticket\n")
  }
  return root
}

export function cleanupRoots(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
}
