// Filing the escalations an audit is responsible for: the stuck state and the
// remediation markers written by the archive.

import * as Log from "@nocowboy/core/util/log"
import { markEscalatedInRoadmap, readRoadmapMerged } from "@/nocowboy/roadmap/archive"
import {
  escalatedAtOf,
  escalationPendingOf,
  type EscalationPending,
  remediationOf,
} from "@/nocowboy/roadmap/remediation"
import { markAttemptEscalated, type AuditLast, type AuditState } from "@/nocowboy/roadmap/audit-attempts"
import { callTool } from "@/nocowboy/nutausik-client"

const log = Log.create({ service: "roadmap.audit" })

/**
 * File the P1 once per stuck state. The flag is written before the call: a dead
 * memory daemon must not turn "escalate once" into "escalate every turn" — the
 * tool output still names the cause and the cure.
 */
export function escalateStuckAudit(root: string, sessionID: string, state: AuditState, last: AuditLast): void {
  markAttemptEscalated(root, state, last)
  const reason = [
    `Completion audit is stuck at head ${state.head.slice(0, 12)}, done ${state.done}, mode ${state.mode ?? "full"}: ${last.interruptedStreak ?? 3} consecutive interruptions without a verdict.`,
    `reason: ${last.interruptedReason ?? "the verifier never reached a verdict"}`,
    "The harness stopped the automatic retry — re-running it unchanged spins. Cure: raise NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS or split the heavy verify directive into smaller commands. A new HEAD or a promotion re-arms the audit.",
  ].join("\n")
  callTool("nutausik_escalate", { severity: "P1", agent: "harness", reason }, { projectDir: root, sessionID })
    .then((result) => {
      if (!result.ok) log.warn("failed to record stuck-audit escalation", { code: result.error.code })
    })
    .catch((error) => log.warn("stuck-audit escalation rejected", { error: String(error) }))
}

/**
 * File the escalation every remediation marker asks for, once.
 *
 * `archive.ts` writes the marker (`remediation.escalation_pending`) when an item
 * blocks: a human cause on the first attach, machine work after the third
 * strategy. This is the side effect half — it names the trail and stamps
 * `escalated_at` so the next wave stays silent (ADR-024).
 */
export async function escalateRemediationPending(
  root: string,
  sessionID?: string,
  /** Test seam: the escalation transport. Defaults to the NUTAUSIK tool. */
  file: typeof callTool = callTool,
): Promise<void> {
  const merged = readRoadmapMerged(root)
  const pending = pendingEscalations(merged.data?.features ?? [])
  if (pending.length === 0) return
  const stamped: Array<{ id: string; at: string; escalationId?: string }> = []
  for (const { id, marker, record } of pending) {
    const trail = escalationTrail({ id, marker, record })
    try {
      const result = await file(
        "nutausik_escalate",
        { severity: marker.severity, agent: "harness", task_id: id, reason: trail.join("\n") },
        { projectDir: root, ...(sessionID ? { sessionID } : {}) },
      )
      if (!result.ok) {
        log.warn("failed to record remediation escalation", { item: id, code: result.error.code })
        continue
      }
      stamped.push({
        id,
        at: new Date().toISOString(),
        ...(escalationIdOf(result.text) ? { escalationId: escalationIdOf(result.text) } : {}),
      })
    } catch (error) {
      log.warn("remediation escalation rejected", { item: id, error: String(error) })
    }
  }
  if (stamped.length === 0) return
  const recorded = markEscalatedInRoadmap(root, stamped)
  if (!recorded.ok) log.warn("could not stamp escalated_at", { error: recorded.error })
}

interface PendingEscalation {
  id: string
  marker: EscalationPending
  record: ReturnType<typeof remediationOf>
}

/** Rows that still owe an escalation: a marker, or a pre-ADR-024 blocked row. */
function pendingEscalations(features: any[]): PendingEscalation[] {
  return features.flatMap((feature) => {
    const id = typeof feature?.id === "string" ? feature.id : ""
    if (!id) return []
    const record = remediationOf(feature)
    const marker = escalationPendingOf(feature)
    if (marker) return [{ id, marker, record }]
    // Backfill (AC7): a row blocked before ADR-024 carries a remediation record
    // and prose, but no marker. File it once, then the stamp keeps it silent.
    if (feature.status !== "blocked" || !record || escalatedAtOf(feature)) return []
    const kind = record.kind === "human" ? "human" : "machine"
    return [
      {
        id,
        marker: {
          kind,
          severity: kind === "human" ? "P0" : "P1",
          at: new Date().toISOString(),
          ...(typeof record.attempts === "number" ? { attempts: record.attempts } : {}),
        },
        record,
      },
    ]
  })
}

/** The reason trail a human reads on the escalation, one cause per line. */
function escalationTrail(args: PendingEscalation): string[] {
  const { id, marker, record } = args
  return [
    marker.kind === "human"
      ? `Roadmap item \`${id}\` stopped on a human cause; the harness will not retry it.`
      : `Roadmap item \`${id}\` exhausted ${marker.attempts ?? 3} repair strategies.`,
    `kind: ${marker.kind} · severity: ${marker.severity}`,
    ...(record ? [`reason: ${record.reason}`] : []),
    ...(record?.why ? [`why: ${record.why}`] : []),
    ...(record?.strategy && record.strategy.length > 0 ? [`last strategy: ${record.strategy.join(" -> ")}`] : []),
    ...(record?.failed ?? [])
      .slice(0, 6)
      .map((item) => `failed: ${item.type} ${item.target}${item.kind ? ` [${item.kind}]` : ""}`),
    marker.kind === "machine"
      ? "Cure: fix the cause, or re-arm the item with a new strategy. The same retry will not run again."
      : "Cure: provide the resource or the decision, then re-arm the item.",
  ]
}

/** The escalation id from the tool's JSON, when it returns one. */
function escalationIdOf(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { id?: unknown; escalation?: { id?: unknown } }
    const value = parsed.escalation?.id ?? parsed.id
    return typeof value === "string" && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}
