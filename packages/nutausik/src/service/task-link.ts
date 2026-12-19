import type { SQLiteBackend } from '../backend/database.js'
import * as crud from '../backend/crud.js'
import { ServiceError } from '../utils/helpers.js'
import { readRoadmapFeatures, roadmapTaskSlug } from './roadmap-features.js'
import { taskStart } from './task.js'

/**
 * The single link between a roadmap item and its NUTAUSIK task.
 *
 * Roadmap is the source of truth for *whether the work exists*; the task is the
 * execution record. Exactly one task may carry a given `feature_id`, so the
 * default slug is derived from the feature id and reused on every call. This is
 * what makes `task_start(feature=…)` and `nocowboy roadmap work <id>` idempotent:
 * a repeated start returns the same task instead of opening a second board.
 */

export interface LinkFeatureTaskOptions {
  /** Project root that owns `docs/roadmap.json` and `.nutausik/nutausik.db`. */
  projectRoot: string
  featureId: string
  /** Move the linked task to `active` (QG-0 applies). */
  start?: boolean
  /** Overrides, mainly for tests and for a re-link with better context. */
  title?: string
  goal?: string
  acceptanceCriteria?: string
}

export interface LinkedFeatureTask {
  slug: string
  featureId: string
  created: boolean
  started: boolean
  status: string
  /** Other live tasks linked to the same feature. Non-empty means drift. */
  duplicates: string[]
}

function resolveFeature(projectRoot: string, featureId: string) {
  const roadmap = readRoadmapFeatures(projectRoot)
  if (roadmap.error) {
    throw new ServiceError(
      `QG-0 BLOCKED: cannot prove roadmap feature '${featureId}': ${roadmap.error}. ` +
      `Create docs/roadmap.json or use kind='internal'/'research' for work that is not roadmap product work.`,
    )
  }
  const feature = roadmap.features.find((entry) => entry.id === featureId)
  if (!feature) {
    throw new ServiceError(
      `QG-0 BLOCKED: roadmap feature '${featureId}' does not exist in ${roadmap.path}. ` +
      `Add the item to the roadmap first (nocowboy roadmap import) or use kind='internal'/'research'.`,
    )
  }
  return feature
}

/**
 * Create or reuse the one task linked to a roadmap feature. A repeat call is
 * idempotent: it never creates a second row for the same feature.
 */
export function linkFeatureTask(be: SQLiteBackend, options: LinkFeatureTaskOptions): LinkedFeatureTask {
  const featureId = options.featureId.trim()
  if (!featureId) throw new ServiceError('A roadmap feature id is required.')

  const feature = resolveFeature(options.projectRoot, featureId)
  const slug = roadmapTaskSlug(featureId)
  const linked = crud.taskListByFeature(be, featureId)
  const canonical = linked.find((task) => task.slug === slug)
  const chosen = canonical ?? linked[0]
  const duplicates = linked.map((task) => task.slug).filter((name) => name !== chosen?.slug)

  if (chosen) return refreshLinked(be, chosen, featureId, duplicates, options)

  // A slug collision with an archived task is the only way taskAdd can fail
  // here. Reuse that row rather than opening a duplicate: archive is history,
  // not a different item.
  const archived = crud.taskGet(be, slug)
  if (archived) return reviveArchived(be, slug, featureId, options)

  return createLinked(be, slug, featureId, feature, options)
}

function refreshLinked(
  be: SQLiteBackend,
  chosen: { slug: string; status: string },
  featureId: string,
  duplicates: string[],
  options: LinkFeatureTaskOptions,
): LinkedFeatureTask {
  // Refresh the context fields only when the caller supplied them; never
  // overwrite a task the worker has already edited.
  const patch: Record<string, unknown> = { feature_id: featureId, kind: 'product' }
  if (options.title) patch.title = options.title
  if (options.goal) patch.goal = options.goal
  if (options.acceptanceCriteria) patch.acceptance_criteria = options.acceptanceCriteria
  crud.taskUpdate(be, chosen.slug, patch)
  const started = options.start ? startLinked(be, chosen.slug, options.projectRoot) : false
  const fresh = crud.taskGet(be, chosen.slug)
  return {
    slug: chosen.slug,
    featureId,
    created: false,
    started,
    status: fresh?.status ?? chosen.status,
    duplicates,
  }
}

function reviveArchived(
  be: SQLiteBackend,
  slug: string,
  featureId: string,
  options: LinkFeatureTaskOptions,
): LinkedFeatureTask {
  crud.taskUpdate(be, slug, {
    archived_at: null,
    feature_id: featureId,
    kind: 'product',
    ...(options.title ? { title: options.title } : {}),
    ...(options.goal ? { goal: options.goal } : {}),
    ...(options.acceptanceCriteria ? { acceptance_criteria: options.acceptanceCriteria } : {}),
  })
  const started = options.start ? startLinked(be, slug, options.projectRoot) : false
  const fresh = crud.taskGet(be, slug)
  return { slug, featureId, created: false, started, status: fresh?.status ?? 'planning', duplicates: [] }
}

function createLinked(
  be: SQLiteBackend,
  slug: string,
  featureId: string,
  feature: { title?: string; acceptanceCriteria?: string },
  options: LinkFeatureTaskOptions,
): LinkedFeatureTask {
  crud.taskAdd(be, slug, options.title || feature.title || featureId, {
    feature_id: featureId,
    kind: 'product',
    goal: options.goal ?? feature.title ?? featureId,
    acceptance_criteria: options.acceptanceCriteria ?? feature.acceptanceCriteria ?? null,
  })
  const started = options.start ? startLinked(be, slug, options.projectRoot) : false
  const fresh = crud.taskGet(be, slug)
  return { slug, featureId, created: true, started, status: fresh?.status ?? 'planning', duplicates: [] }
}

/** Start the linked task; QG-0 failures propagate with their own explanation. */
function startLinked(be: SQLiteBackend, slug: string, projectRoot: string): boolean {
  const task = crud.taskGet(be, slug)
  if (task?.status === 'active') return false
  taskStart(be, slug, { projectRoot })
  return true
}
