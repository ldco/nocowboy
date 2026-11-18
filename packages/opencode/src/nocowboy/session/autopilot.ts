/**
 * Autopilot — the harness half of an unsupervised goal run.
 *
 * An agent cannot cross the turn boundary: when the model stops producing tool
 * calls the turn ends. A goal run that must "keep going" needs the *harness* to
 * inject the next step. This module is that injection:
 *
 *  - `shouldContinue` is the pure gate (unit-testable, no I/O);
 *  - `buildContinuation` builds the synthetic user message the loop persists to
 *    restart itself.
 *
 * The implementation is split by responsibility under `autopilot/`: policy
 * (gates, limits), the roadmap summary and slot pool, the instruction texts and
 * the message builders. This file is the stable `Autopilot` surface.
 */
import * as policy from "./autopilot/policy"
import * as summary from "./autopilot/summary"
import * as summaryParse from "./autopilot/summary-parse"
import * as summaryRead from "./autopilot/summary-read"
import * as goalStageMod from "./autopilot/goal-stage"
import * as pool from "./autopilot/pool"
import * as poolBatchMod from "./autopilot/pool-batch"
import * as items from "./autopilot/items"
import * as escalations from "./autopilot/escalations"
import * as instructionPreflight from "./autopilot/instruction-preflight"
import * as instructionResume from "./autopilot/instruction-resume"
import * as instructionStage from "./autopilot/instruction-stage"
import * as instructionRemediation from "./autopilot/instruction-remediation"
import * as instructionIsolation from "./autopilot/instruction-isolation"
import * as instructionAudit from "./autopilot/instruction-audit"
import * as continuationTextMod from "./autopilot/continuation-text"
import * as build from "./autopilot/build"

export { AUTO_CONTINUE_MAX, STALL_ESCALATE, STALL_STOP } from "./autopilot/limits"

export namespace Autopilot {
  export type RoadmapSummary = summary.RoadmapSummary
  export type SlotPoolBatch = pool.SlotPoolBatch
  export type OpenEscalation = escalations.OpenEscalation

  export const metricsRunId = policy.metricsRunId
  export const markStaleHalt = policy.markStaleHalt
  export const isStaleHalted = policy.isStaleHalted
  export const clearStaleHalt = policy.clearStaleHalt
  export const staleBuildStop = policy.staleBuildStop
  export const shouldContinue = policy.shouldContinue

  export const roadmapSummaryFrom = summaryParse.roadmapSummaryFrom
  export const readRoadmap = summaryRead.readRoadmap
  export const goalStage = goalStageMod.goalStage

  export const batch = pool.batch
  export const batchTouchMap = pool.batchTouchMap
  export const poolBatch = poolBatchMod.poolBatch

  export const currentStage = items.currentStage
  export const actionItems = items.actionItems
  export const runShouldEnd = items.runShouldEnd
  export const humanBlockedStop = items.humanBlockedStop
  export const roadmapComplete = items.roadmapComplete
  export const judgeRequired = items.judgeRequired
  export const stallAction = items.stallAction

  export const escalationInstruction = escalations.escalationInstruction
  export const escalationText = escalations.escalationText

  export const scopeInstruction = instructionPreflight.scopeInstruction
  export const preflightInstruction = instructionPreflight.preflightInstruction
  export const resumeInstruction = instructionResume.resumeInstruction
  export const resumeHandoff = instructionResume.resumeHandoff
  export const stageInstruction = instructionStage.stageInstruction
  export const remediationInstruction = instructionRemediation.remediationInstruction
  export const blockedInstruction = instructionRemediation.blockedInstruction
  export const isolationInstruction = instructionIsolation.isolationInstruction

  export const auditInstruction = instructionAudit.auditInstruction
  export const auditPassedText = instructionAudit.auditPassedText
  export const auditFailedText = instructionAudit.auditFailedText
  export const auditScopedPassedText = instructionAudit.auditScopedPassedText
  export const auditCompletionPassedText = instructionAudit.auditCompletionPassedText
  export const auditCompletionFailedText = instructionAudit.auditCompletionFailedText
  export const auditScopedFailedText = instructionAudit.auditScopedFailedText

  export const continuationText = continuationTextMod.continuationText

  export const buildMessage = build.buildMessage
  export const buildContinuation = build.buildContinuation
}
