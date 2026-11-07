import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The roadmap is the plan; a NUTAUSIK `product` task executes one of its items.
 * QG-0 must therefore be able to answer one question without the harness: does
 * this feature exist in `docs/roadmap.json`? This module is the only reader, so
 * `task_start`, the auto-linker and `task_done` cannot disagree about it.
 */

export interface RoadmapFeatureRef {
  id: string
  title?: string
  status?: string
  notes?: string
  /** Rendered acceptance criteria, ready to become the task's AC field. */
  acceptanceCriteria?: string
}

export interface RoadmapReadResult {
  features: RoadmapFeatureRef[]
  /** Absolute path of the file that was read. */
  path: string
  /** Parse/read failure; features is empty when set. */
  error?: string
}

interface RawAcceptanceCriterion {
  check?: unknown
  verify?: unknown
  critical?: unknown
}

/** Render the roadmap's structured AC list into the task's one text field. */
function renderAcceptanceCriteria(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const lines: string[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const criterion = entry as RawAcceptanceCriterion
    if (typeof criterion.check !== 'string' || !criterion.check.trim()) continue
    const verify = typeof criterion.verify === 'string' && criterion.verify.trim() ? ` (verify: ${criterion.verify.trim()})` : ''
    lines.push(`- ${criterion.critical === true ? '[critical] ' : ''}${criterion.check.trim()}${verify}`)
  }
  return lines.length ? lines.join('\n') : undefined
}

/** Read the active roadmap. A missing/invalid file is an error for QG-0. */
export function readRoadmapFeatures(projectRoot: string): RoadmapReadResult {
  const path = join(projectRoot, 'docs', 'roadmap.json')
  if (!existsSync(path)) {
    return { features: [], path, error: `docs/roadmap.json not found at ${path}` }
  }
  let data: unknown
  try {
    data = JSON.parse(readFileSync(path, 'utf-8'))
  } catch (error) {
    return { features: [], path, error: `cannot parse ${path}: ${error instanceof Error ? error.message : String(error)}` }
  }
  const list = (data as { features?: unknown })?.features
  if (!Array.isArray(list)) return { features: [], path }
  const features: RoadmapFeatureRef[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    if (typeof record.id !== 'string' || !record.id.trim()) continue
    const acceptanceCriteria = renderAcceptanceCriteria(record.acceptance_criteria)
    features.push({
      id: record.id.trim(),
      ...(typeof record.title === 'string' ? { title: record.title } : {}),
      ...(typeof record.status === 'string' ? { status: record.status } : {}),
      ...(typeof record.notes === 'string' ? { notes: record.notes } : {}),
      ...(acceptanceCriteria ? { acceptanceCriteria } : {}),
    })
  }
  return { features, path }
}

/** The deterministic task slug for a feature. Idempotency depends on it. */
export function roadmapTaskSlug(featureId: string): string {
  const prefix = 'roadmap-'
  const cleaned = featureId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const base = `${prefix}${cleaned || 'feature'}`
  if (base.length <= 64 && cleaned === featureId) return base
  // Keep the slug unique and inside the schema's 64-char CHECK. A stable hash
  // of the original id is the only collision-free truncation — and it also
  // separates two feature ids that sanitize to the same text.
  const hash = createHash('sha1').update(featureId).digest('hex').slice(0, 8)
  const head = (cleaned || 'feature').slice(0, 64 - prefix.length - hash.length - 1)
  return `${prefix}${head}-${hash}`
}

/** Whether the feature exists in the active roadmap (the QG-0 answer). */
export function featureExists(projectRoot: string, featureId: string): boolean {
  const read = readRoadmapFeatures(projectRoot)
  return read.features.some((feature) => feature.id === featureId)
}
