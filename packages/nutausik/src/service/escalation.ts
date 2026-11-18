import { createHash, randomUUID } from 'node:crypto'
import type { SQLiteBackend } from '../backend/database.js'
import * as crud from '../backend/crud.js'
import { projectRootOf } from '../backend/open.js'
import {
  VALID_ESCALATION_SEVERITIES,
  type EscalationChannel,
  type EscalationRow,
  type EscalationSeverity,
} from '../types/index.js'
import { ServiceError, utcnowIso, validateContent, validateLength } from '../utils/helpers.js'

/** Where an escalation came from: the role and the work item it was working on. */
export interface EscalationSource {
  agent: string
  taskID: string | null
}

/** A persisted escalation, camelCase for every consumer (MCP, tools, TUI, handoff). */
export interface Escalation {
  id: string
  severity: EscalationSeverity
  source: EscalationSource
  reason: string
  target: string
  channel: EscalationChannel
  blocking: boolean
  createdAt: string
  ack: boolean
  ackedAt: string | null
  /** Proof that the cause is gone (ADR-015). Null while still unresolved. */
  resolution: string | null
  resolvedAt: string | null
  /** True when `escalationCreate` returned an already-open identical blocker. */
  alreadyOpen?: boolean
  /**
   * The repository this blocker belongs to. Null when the row predates the
   * column; a renderer then shows no marker instead of guessing.
   */
  projectRoot: string | null
}

/** The routing decision for a severity — the single source of truth for P0/P1/P2. */
export interface EscalationRoute {
  severity: EscalationSeverity
  channel: EscalationChannel
  blocking: boolean
  /** Default addressee; an explicit target on the escalation overrides it. */
  target: string
}

export interface EscalationCreateInput {
  severity: string
  agent: string
  taskID?: string | null
  reason: string
  target?: string | null
  /**
   * The repository the blocker belongs to. Defaults to the backend's own
   * project: the store is per-repository, so a filing session can only reach
   * its own database, and the row must say which one it was.
   */
  projectRoot?: string | null
}

const ROUTES: Record<EscalationSeverity, EscalationRoute> = {
  P0: { severity: 'P0', channel: 'human', blocking: true, target: 'human' },
  P1: { severity: 'P1', channel: 'review', blocking: false, target: 'reviewer' },
  P2: { severity: 'P2', channel: 'backlog', blocking: false, target: 'backlog' },
}

const SEVERITY_RANK: Record<EscalationSeverity, number> = { P0: 0, P1: 1, P2: 2 }

export function isEscalationSeverity(value: string): value is EscalationSeverity {
  return (VALID_ESCALATION_SEVERITIES as readonly string[]).includes(value)
}

/**
 * P0 wakes the human with a blocking prompt, P1 joins the review queue without
 * blocking, P2 is filed for the backlog without interrupting the run.
 */
export function routeEscalation(severity: string): EscalationRoute {
  if (!isEscalationSeverity(severity)) {
    throw new ServiceError(
      `Invalid escalation severity '${severity}'. Must be one of: ${VALID_ESCALATION_SEVERITIES.join(', ')}`,
    )
  }
  return ROUTES[severity]
}

function toEscalation(row: EscalationRow): Escalation {
  return {
    id: row.id,
    severity: row.severity,
    source: { agent: row.source_agent, taskID: row.source_task_id },
    reason: row.reason,
    target: row.target,
    channel: row.channel,
    blocking: row.blocking === 1,
    createdAt: row.created_at,
    ack: row.ack === 1,
    ackedAt: row.acked_at,
    resolution: row.resolution,
    resolvedAt: row.resolved_at,
    projectRoot: row.project_root ?? null,
  }
}

/**
 * Identity of a blocker, independent of who filed it and when: the same
 * severity, work item and reason means the same unresolved cause, so a repeat
 * call must not create a second row (ADR-015 §4).
 */
export function escalationDedupKey(input: { severity: string; taskID: string | null; reason: string }): string {
  return createHash('sha1')
    .update(`${input.severity}\u0000${input.taskID ?? ''}\u0000${input.reason}`)
    .digest('hex')
}

/** Create and persist an escalation, routing it by severity. */
export function escalationCreate(be: SQLiteBackend, input: EscalationCreateInput): Escalation {
  const route = routeEscalation(input.severity)
  const agent = input.agent.trim()
  const reason = input.reason.trim()
  validateContent(agent, 'Source agent')
  validateContent(reason, 'Escalation reason')
  validateLength(agent, 'Source agent', 200)
  validateLength(reason, 'Escalation reason', 4000)

  const target = input.target?.trim() || route.target
  const id = randomUUID()
  const createdAt = utcnowIso()
  const taskID = input.taskID?.trim() || null
  const requested = input.projectRoot?.trim()
  const projectRoot = requested && requested.length > 0 ? requested : projectRootOf(be)
  const dedupKey = escalationDedupKey({ severity: route.severity, taskID, reason })

  // The same unresolved blocker filed twice is one work item, not two: return
  // the open record instead of growing the queue (ADR-015 §4).
  const existing = crud.escalationGetByDedupKey(be, dedupKey)
  if (existing) return { ...toEscalation(existing), alreadyOpen: true }

  crud.escalationAdd(be, {
    id,
    severity: route.severity,
    source_agent: agent,
    source_task_id: taskID,
    reason,
    target,
    channel: route.channel,
    blocking: route.blocking ? 1 : 0,
    created_at: createdAt,
    dedup_key: dedupKey,
    project_root: projectRoot,
  })

  return {
    id,
    severity: route.severity,
    source: { agent, taskID },
    reason,
    target,
    channel: route.channel,
    blocking: route.blocking,
    createdAt,
    ack: false,
    ackedAt: null,
    resolution: null,
    resolvedAt: null,
    projectRoot,
  }
}

export function escalationGet(be: SQLiteBackend, id: string): Escalation | undefined {
  const row = crud.escalationGet(be, id)
  return row ? toEscalation(row) : undefined
}

export interface EscalationListOptions {
  includeAcked?: boolean
  severity?: string
}

export function escalationList(be: SQLiteBackend, options?: EscalationListOptions): Escalation[] {
  const severity = options?.severity?.trim()
  if (severity && !isEscalationSeverity(severity)) {
    throw new ServiceError(
      `Invalid escalation severity '${severity}'. Must be one of: ${VALID_ESCALATION_SEVERITIES.join(', ')}`,
    )
  }
  return crud.escalationList(be, {
    includeAcked: options?.includeAcked,
    ...(severity ? { severity } : {}),
  }).map(toEscalation)
}

/** Open escalations, most severe first, then newest first. */
export function escalationOpen(be: SQLiteBackend): Escalation[] {
  return escalationList(be).sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.createdAt.localeCompare(a.createdAt),
  )
}

export interface EscalationAckResult {
  escalation: Escalation
  /** True when the escalation was already acknowledged by an earlier call. */
  alreadyAcked: boolean
}

/** Acknowledge (clear) an escalation. Repeating the call is idempotent. */
export function escalationAck(be: SQLiteBackend, id: string): EscalationAckResult {
  const existing = escalationGet(be, id)
  if (!existing) throw new ServiceError(`Escalation '${id}' not found`)
  if (existing.ack) return { escalation: existing, alreadyAcked: true }

  const updated = crud.escalationAck(be, id, utcnowIso())
  if (!updated) throw new ServiceError(`Escalation '${id}' not found`)
  return { escalation: toEscalation(updated), alreadyAcked: false }
}

export interface EscalationResolveResult {
  escalation: Escalation
  /** True when the escalation was already resolved by an earlier call. */
  alreadyResolved: boolean
}

/**
 * Close an escalation with evidence that its cause is gone. A bare "looks fine"
 * is not a resolution: the reason is required, and the first recorded evidence
 * wins on a repeated call (ADR-015 §2).
 */
export function escalationResolve(be: SQLiteBackend, id: string, resolution: string): EscalationResolveResult {
  const existing = escalationGet(be, id)
  if (!existing) throw new ServiceError(`Escalation '${id}' not found`)
  if (existing.resolvedAt) return { escalation: existing, alreadyResolved: true }

  const evidence = resolution.trim()
  validateContent(evidence, 'Escalation resolution')
  validateLength(evidence, 'Escalation resolution', 4000)

  const updated = crud.escalationResolve(be, id, evidence, utcnowIso())
  if (!updated) throw new ServiceError(`Escalation '${id}' not found`)
  return { escalation: toEscalation(updated), alreadyResolved: false }
}
