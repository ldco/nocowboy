import { dirname } from 'node:path'
import type { SQLiteBackend } from '../backend/database.js'
import * as crud from '../backend/crud.js'
import { ServiceError, utcnowIso, safeSingleLine } from '../utils/helpers.js'
import { validateSlug, validateTaskAddInputs, validateContent } from './validation.js'
import { runVerifyForTask } from './verification.js'
import { readRoadmapFeatures } from './roadmap-features.js'
import { toNullable } from './task-add-fields.js'
import { VALID_TASK_KINDS, type VerificationResult } from '../types/index.js'
import {
  CERTIFICATION_EVIDENCE_REFUSAL,
  CERTIFICATION_UNAVAILABLE_REFUSAL,
  type CertificationState,
} from '../gates/defaults.js'

/** The project root that owns `.nutausik/nutausik.db`, for roadmap lookups. */
function projectRootFor(be: SQLiteBackend, explicit?: string): string {
  if (explicit) return explicit
  if (be.dbPath && be.dbPath !== ':memory:') return dirname(dirname(be.dbPath))
  return process.cwd()
}

export interface TaskStartOptions {
  /** Project root holding `docs/roadmap.json`; inferred from the DB otherwise. */
  projectRoot?: string
}

export interface TaskDoneOptions extends TaskStartOptions {
  /** Observed memory endpoint status at completion (available | degraded | unavailable). */
  memoryStatus?: string
}

const LIFECYCLE_TRANSITIONS: Record<string, string[]> = {
  planning: ['active'],
  active: ['blocked', 'review', 'done', 'done_with_concerns'],
  blocked: ['active', 'done', 'done_with_concerns'],
  review: ['active', 'done', 'done_with_concerns'],
  done: [],
  done_with_concerns: [],
}

/** The observable memory endpoint statuses accepted by task_done. */
const VALID_MEMORY_STATUSES = ['available', 'degraded', 'unavailable'] as const
function requireStatusTransition(from: string, to: string): void {
  const allowed = LIFECYCLE_TRANSITIONS[from]
  if (!allowed?.includes(to)) {
    throw new ServiceError(`Cannot transition task from '${from}' to '${to}'. Allowed transitions from '${from}': ${(allowed ?? []).join(', ') || '(none)'}`)
  }
}

export function taskAdd(
  be: SQLiteBackend,
  slug: string,
  title: string,
  fields?: {
    storySlug?: string | null
    stack?: string | null
    complexity?: string | null
    role?: string | null
    goal?: string | null
    acceptanceCriteria?: string | null
    tier?: string | null
    callBudget?: number | null
    defectOf?: string | null
    scope?: string | null
    scopeExclude?: string | null
    featureId?: string | null
    kind?: string | null
  },
): string {
  validateSlug(slug)
  validateTaskAddInputs(fields?.stack, fields?.complexity, fields?.callBudget, fields?.tier)
  const kind = fields?.kind ?? 'internal'
  if (!(VALID_TASK_KINDS as readonly string[]).includes(kind)) {
    throw new ServiceError(`Invalid task kind '${kind}'. Valid: ${VALID_TASK_KINDS.join(', ')}`)
  }

  const existing = crud.taskGet(be, slug)
  if (existing) throw new ServiceError(`Task '${slug}' already exists.`)

  let storyId: number | null = null
  if (fields?.storySlug) {
    const story = crud.storyGet(be, fields.storySlug)
    if (!story) throw new ServiceError(`Story '${fields.storySlug}' not found.`)
    storyId = story.id
  }

  if (fields?.defectOf) {
    const parent = crud.taskGet(be, fields.defectOf)
    if (!parent) throw new ServiceError(`Defect parent task '${fields.defectOf}' not found.`)
  }

  crud.taskAdd(be, slug, safeSingleLine(title), {
    story_id: storyId,
    stack: toNullable(fields?.stack),
    complexity: toNullable(fields?.complexity) as 'simple' | 'medium' | 'complex' | null,
    role: toNullable(fields?.role),
    goal: toNullable(fields?.goal),
    acceptance_criteria: toNullable(fields?.acceptanceCriteria),
    tier: toNullable(fields?.tier) as 'trivial' | 'light' | 'moderate' | 'substantial' | 'deep' | null,
    call_budget: toNullable(fields?.callBudget),
    defect_of: toNullable(fields?.defectOf),
    scope: toNullable(fields?.scope),
    scope_exclude: toNullable(fields?.scopeExclude),
    feature_id: toNullable(fields?.featureId),
    kind: (kind as 'product' | 'internal' | 'research'),
  })

  return `Task '${slug}' created (status: planning).`
}

export function taskAddQuick(
  be: SQLiteBackend,
  title: string,
  goal?: string | null,
  role?: string | null,
  stack?: string | null,
  acceptance?: string | null,
): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'task'
  const uniq = `${slug}-${Date.now().toString(36)}`
  return taskAdd(be, uniq, title, { goal, role, stack, acceptanceCriteria: acceptance })
}

export function taskStart(be: SQLiteBackend, slug: string, options: TaskStartOptions = {}): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)

  if (task.status === 'active') return `Task '${slug}' is already active.`

  requireStatusTransition(task.status, 'active')

  // QG-0 for a product task is roadmap context, not prose: the feature must
  // exist in docs/roadmap.json, otherwise the task would execute a plan item
  // nobody approved. `internal`/`research` are explicitly allowed to stand
  // alone and never participate in roadmap promotion.
  if (task.kind === 'product') {
    const root = projectRootFor(be, options.projectRoot)
    if (!task.feature_id) {
      throw new ServiceError(
        `QG-0 BLOCKED: product task '${slug}' has no feature_id.\n` +
        `  Link it to a roadmap item: task_start(feature='<slug>'), or create the task with kind='internal'/'research' if it is not roadmap product work.`,
      )
    }
    const roadmap = readRoadmapFeatures(root)
    if (roadmap.error) {
      throw new ServiceError(
        `QG-0 BLOCKED: product task '${slug}' links to '${task.feature_id}', but the roadmap is unreadable: ${roadmap.error}`,
      )
    }
    if (!roadmap.features.some((feature) => feature.id === task.feature_id)) {
      throw new ServiceError(
        `QG-0 BLOCKED: product task '${slug}' links to roadmap feature '${task.feature_id}', which is not in ${roadmap.path}.\n` +
        `  Add the item to the roadmap or link a real feature; use kind='internal'/'research' for work outside the roadmap.`,
      )
    }
  }

  if (!task.goal || !task.acceptance_criteria) {
    throw new ServiceError(
      `QG-0 BLOCKED: Task '${slug}' has no goal or acceptance criteria.\n` +
      `  Define both before starting: task_update('${slug}', goal='...', acceptance_criteria='...')`
    )
  }

  crud.taskUpdate(be, slug, {
    status: 'active',
    started_at: utcnowIso(),
    attempts: (task.attempts ?? 0) + 1,
  })

  crud.eventAdd(be, 'task', slug, 'status_changed', JSON.stringify({ from: task.status, to: 'active' }))

  return `Task '${slug}' started. QG-0 passed (goal + AC present).`
}

export async function taskDone(be: SQLiteBackend, slug: string, acVerified = false, options: TaskDoneOptions = {}): Promise<Record<string, unknown>> {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)

  if (task.status === 'done') {
    return { ok: true, slug, message: `Task '${slug}' was already done.`, warnings: [] }
  }

  requireStatusTransition(task.status, 'done')

  // Certification contract: unavailable means no certification gate ran for this
  // completion. A gate that did not run is not a gate that passed, so done
  // requires an explicit manual override backed by recorded AC evidence.
  const memoryStatus = options.memoryStatus
  if (memoryStatus !== undefined && !(VALID_MEMORY_STATUSES as readonly string[]).includes(memoryStatus)) {
    throw new ServiceError(`Invalid memory_status '${memoryStatus}'. Valid: ${VALID_MEMORY_STATUSES.join(', ')}`)
  }
  let certificationState: CertificationState = 'gates'
  if (memoryStatus === 'unavailable') {
    if (!acVerified) throw new ServiceError(CERTIFICATION_UNAVAILABLE_REFUSAL)
    const evidence = crud.taskLogList(be, slug, 'done').some((row) => row.message.startsWith('AC Evidence:'))
    if (!evidence) throw new ServiceError(CERTIFICATION_EVIDENCE_REFUSAL)
    certificationState = 'manual'
  } else if (memoryStatus === 'degraded') {
    certificationState = 'degraded'
  }

  // Phase 4: Auto-verification loop (QG-2)
  // QG-2 promises evidence for every acceptance criterion. A recent successful
  // verification run for this task is itself evidence (verificationResult stays
  // null, cache_status becomes 'manual'). Otherwise the task MUST declare
  // relevant_files and pass the verify pipeline — an empty relevant_files list,
  // or a pipeline that ran zero gates, is NOT evidence.
  let verificationResult: VerificationResult | null = null
  if (!acVerified) {
    if (!crud.hasRecentVerification(be, slug)) {
      const raw = task.relevant_files || '[]'
      let files: string[] = []
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) files = parsed.map(String)
      } catch { /* ignore malformed relevant_files */ }

      if (files.length === 0) {
        throw new ServiceError(
          `QG-2 BLOCKED: Task '${slug}' has no relevant_files and no evidence of work.\n` +
          `  QG-2 requires evidence for every acceptance criterion. Either:\n` +
          `    1. Declare the changed files and verify them:\n` +
          `       task_update('${slug}', relevant_files='["src/foo.ts"]')\n` +
          `       verify --task ${slug}\n` +
          `    2. Or complete with an explicit override: task_done('${slug}', ac_verified=true).`
        )
      }

      try {
        verificationResult = await runVerifyForTask(be, slug, files)
      } catch (e) {
        verificationResult = {
          ok: false,
          task_slug: slug,
          gates: [],
          blocking_failures: [{ gate: 'auto-verify', severity: 'block', files: [], output: `Auto-verify error: ${e}` }],
          warnings: [],
          cache_status: 'disabled',
          files_hash: null,
          ran_at: new Date().toISOString(),
        }
      }

      if (!verificationResult.ok) {
        const failList = verificationResult.blocking_failures.map(f => `  - ${f.gate}: ${f.output}`).join('\n')
        throw new ServiceError(
          `QG-2 BLOCKED: Task '${slug}' verification failed (auto-verify).\n` +
          `Blocking failures:\n${failList}\n\n` +
          `Fix the issues or use ac_verified=true to override.`
        )
      }

      if (verificationResult.gates.length === 0) {
        throw new ServiceError(
          `QG-2 BLOCKED: Task '${slug}' ran zero verification gates — no evidence was produced.\n` +
          `  relevant_files: ${JSON.stringify(files)}\n` +
          `  Declare files that map to a known stack's gates, or complete with ac_verified=true.`
        )
      }
    }
  }

  const blockingFailures: string[] = verificationResult?.blocking_failures?.map(f => `${f.gate}: ${f.output}`) ?? []
  const warnings: string[] = verificationResult?.warnings ?? []
  if (certificationState === 'manual') {
    warnings.push('certification: manual/unchecked, the memory endpoint was unavailable, so no certification gate ran.')
  } else if (certificationState === 'degraded') {
    warnings.push('certification: degraded, at least one memory/gate call failed; report the outcome as degraded.')
  }

  if (!task.acceptance_criteria) warnings.push('Task has no acceptance criteria defined.')
  if (!task.goal) warnings.push('Task has no goal defined.')
  if (!task.plan) warnings.push('Task has no plan defined.')

  // Status projection is one-way: the task records execution, and only a merge
  // plus completion-audit promote the roadmap. This warning keeps "task done" from
  // reading like "feature done".
  let roadmapStatus: string | undefined
  if (task.kind === 'product' && task.feature_id) {
    const roadmap = readRoadmapFeatures(projectRootFor(be, options.projectRoot))
    const feature = roadmap.features.find((entry) => entry.id === task.feature_id)
    roadmapStatus = feature?.status ?? 'missing'
    if (roadmapStatus !== 'merged' && roadmapStatus !== 'done') {
      warnings.push(
        `roadmap item '${task.feature_id}' is '${roadmapStatus}': task_done is execution-only and does not promote it; only merge + completion-audit do.`,
      )
    }
  }

  crud.taskUpdate(be, slug, {
    status: 'done',
    completed_at: utcnowIso(),
  })

  crud.eventAdd(be, 'task', slug, 'status_changed', JSON.stringify({ from: task.status, to: 'done' }))

  crud.taskLogAdd(be, slug, 'Task completed.', 'done')

  return {
    ok: true,
    slug,
    plan_complete: !!task.plan,
    ac_verified: acVerified || !!verificationResult?.ok,
    gates_passed: blockingFailures.length === 0,
    certification_state: certificationState,
    blocking_failures: blockingFailures,
    warnings,
    cache_status: verificationResult?.cache_status ?? 'manual',
    evidence_logged: true,
    roadmap_promoted: false,
    ...(roadmapStatus ? { roadmap_status: roadmapStatus } : {}),
  }
}

export function taskDoneWithConcerns(be: SQLiteBackend, slug: string, concerns?: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)

  if (task.status === 'done' || task.status === 'done_with_concerns') {
    return `Task '${slug}' was already completed.`
  }

  requireStatusTransition(task.status, 'done_with_concerns')

  crud.taskUpdate(be, slug, {
    status: 'done_with_concerns',
    completed_at: utcnowIso(),
  })

  crud.eventAdd(be, 'task', slug, 'status_changed', JSON.stringify({ from: task.status, to: 'done_with_concerns', concerns }))

  const msg = concerns ? `Task completed with concerns: ${concerns}` : 'Task completed with concerns.'
  crud.taskLogAdd(be, slug, msg, 'done')

  return `Task '${slug}' completed with concerns.`
}

export function taskBlock(be: SQLiteBackend, slug: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  requireStatusTransition(task.status, 'blocked')
  crud.taskUpdate(be, slug, { status: 'blocked', blocked_at: utcnowIso() })
  crud.eventAdd(be, 'task', slug, 'status_changed', JSON.stringify({ from: task.status, to: 'blocked' }))
  return `Task '${slug}' blocked.`
}

export function taskUnblock(be: SQLiteBackend, slug: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  requireStatusTransition(task.status, 'active')
  crud.taskUpdate(be, slug, { status: 'active', blocked_at: null })
  crud.eventAdd(be, 'task', slug, 'status_changed', JSON.stringify({ from: task.status, to: 'active' }))
  return `Task '${slug}' unblocked.`
}

export function taskReview(be: SQLiteBackend, slug: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  requireStatusTransition(task.status, 'review')
  crud.taskUpdate(be, slug, { status: 'review' })
  crud.eventAdd(be, 'task', slug, 'status_changed', JSON.stringify({ from: task.status, to: 'review' }))
  return `Task '${slug}' moved to review.`
}

export function taskDelete(be: SQLiteBackend, slug: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  crud.taskDelete(be, slug)
  return `Task '${slug}' deleted.`
}

export function taskMove(be: SQLiteBackend, slug: string, newStorySlug: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  const story = crud.storyGet(be, newStorySlug)
  if (!story) throw new ServiceError(`Story '${newStorySlug}' not found.`)
  crud.taskUpdate(be, slug, { story_id: story.id })
  return `Task '${slug}' moved to story '${newStorySlug}'.`
}

export function taskClaim(be: SQLiteBackend, slug: string, agentId: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  crud.taskUpdate(be, slug, { claimed_by: agentId })
  crud.eventAdd(be, 'task', slug, 'claimed', undefined, agentId)
  return `Task '${slug}' claimed by ${agentId}.`
}

export function taskUnclaim(be: SQLiteBackend, slug: string): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  crud.taskUpdate(be, slug, { claimed_by: null })
  crud.eventAdd(be, 'task', slug, 'unclaimed')
  return `Task '${slug}' released.`
}

export function taskNext(be: SQLiteBackend, agentId?: string): string {
  const task = crud.taskNext(be, agentId)
  if (!task) return 'No available tasks.'
  return `Next task: ${task.slug} — ${task.title} (score: ${task.score ?? 'N/A'})`
}

export function taskLog(be: SQLiteBackend, slug: string, message: string, phase?: string | null): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)
  validateContent(message, 'Message')
  crud.taskLogAdd(be, slug, safeSingleLine(message), phase ?? null)
  return `Logged to task '${slug}'.`
}

// The MCP/CLI layer hands task fields in camelCase (see mcp/handlers.ts
// `taskFields`: acceptance_criteria -> acceptanceCriteria, scope_exclude ->
// scopeExclude, call_budget -> callBudget, defect_of -> defectOf), while the DB
// columns are snake_case and crud.taskUpdate filters by exactly those names.
// taskAdd maps the aliases explicitly; taskUpdate used to pass them through, so
// any aliased field was silently dropped — acceptance_criteria in particular,
// which then made QG-0 block task_start with "no acceptance criteria" even
// though the caller had just set it.
const TASK_UPDATE_ALIASES: Record<string, string> = {
  acceptanceCriteria: 'acceptance_criteria',
  scopeExclude: 'scope_exclude',
  callBudget: 'call_budget',
  defectOf: 'defect_of',
}

export function taskUpdate(
  be: SQLiteBackend,
  slug: string,
  fields: Record<string, unknown>,
): string {
  const task = crud.taskGet(be, slug)
  if (!task) throw new ServiceError(`Task '${slug}' not found.`)

  const updateFields: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue
    updateFields[TASK_UPDATE_ALIASES[k] ?? k] = v
  }
  if (Object.keys(updateFields).length === 0) return 'Nothing to update.'
  crud.taskUpdate(be, slug, updateFields)
  return `Task '${slug}' updated.`
}
