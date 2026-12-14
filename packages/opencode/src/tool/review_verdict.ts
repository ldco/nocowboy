import { Effect, Schema } from "effect"
import path from "node:path"
import * as Tool from "./tool"
import { InstanceState } from "@/effect/instance-state"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { Session } from "@/session/session"
import { GoalService } from "@/nocowboy/session/goal"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { normalizeID } from "@/nocowboy/roadmap/id"
import {
  changedPathsSince,
  requiredDomainChecks,
  validateDomainChecks,
  validateReviewForApproval,
  worktreeTree,
  writeReviewSection,
  type AcEvidence,
  type DomainCheck,
  type ReviewSection,
} from "@/nocowboy/roadmap/merge-artifact"
import { applyVerdict } from "@/nocowboy/roadmap/auto-merge"
import { createFileMetricsSink, verdictPhaseUpdates } from "@/nocowboy/roadmap/metrics"
import { createProjectBatchReviewGate } from "@/nocowboy/audit/batch-review/wiring"
import { semanticSettingsFromConfig } from "@/nocowboy/audit/semantic/live"
import { roadmapMetadataFromConfig } from "@/nocowboy/roadmap/metadata"
import {
  loadReviewQuality,
  openReviewQualityTicket,
  recordAdversarialReview,
  recordReviewVerdict,
  renderReviewQuality,
  resolveReviewQualitySettings,
  summarizeReviewQuality,
} from "@/nocowboy/roadmap/review-quality"

const EvidenceStatus = Schema.Literals(["pass", "fail", "n/a"])

const Parameters = Schema.Struct({
  feature: Schema.String.annotate({ description: "Roadmap item id; must match the worktree directory" }),
  verdict: Schema.Literals(["APPROVED", "REJECTED"]).annotate({ description: "APPROVED only when every AC and check is covered" }),
  ac: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({ description: "Acceptance criterion id" }),
        status: EvidenceStatus,
        evidence: Schema.String.annotate({ description: "Why this status holds; never empty" }),
      }),
    ),
  ).annotate({ description: "Every acceptance criterion with its status and evidence" }),
  checks: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({ description: "security | data | ui | infra | deps | architect_signoff" }),
        status: EvidenceStatus,
        evidence: Schema.String.annotate({ description: "Why this status holds; architect_signoff names alternatives and rollback" }),
      }),
    ),
  ).annotate({ description: "The minimal domain checklist for the changed paths" }),
  adversarial_of: Schema.optional(
    Schema.String.annotate({
      description:
        "Record an ADVERSARIAL re-review of this already-APPROVED item instead of a normal verdict. The review must be performed on a model different from the first reviewer and the author.",
    }),
  ),
  findings: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description: "Confirmed findings the first review missed; required for an adversarial REJECTED verdict",
    }),
  ),
})

const DESCRIPTION = [
  "Record the reviewer's structured verdict for the roadmap item in this worktree.",
  "",
  "This is the ONLY way the review section of `docs/attestations/merge-audits/<id>.json`",
  "is produced. The tool is exposed to the `reviewer` agent only; the harness writes",
  "the verify and merge sections itself after the rebase and the merge.",
  "",
  "The worktree must be committed (a clean HEAD), because `reviewed_tree` is the tree",
  "the reviewer actually read and the merge must land exactly that content. Every",
  "acceptance criterion needs a status and a reason; an APPROVED verdict additionally",
  "needs at least one passing criterion and the domain checks implied by the changed",
  "paths (a new dependency, schema or public API additionally needs `architect_signoff`",
  "with alternatives and a rollback). An APPROVED verdict whose evidence chain is",
  "incomplete is refused HERE, before anything is queued.",
  "",
  "Inside a roadmap run the verdict is also recorded in the run's review-quality log.",
  "Every Nth approval (config `review.quality.sample_every`) and EVERY item whose",
  "required checks include a high-risk domain (security/data/api/infra/deps) is",
  "sampled for an adversarial re-review by a different model. Record that re-review",
  "with `adversarial_of`; it is refused when the model matches the first reviewer or",
  "the author.",
  "",
  "An APPROVED verdict for the current tree enqueues the item into the global merge",
  "queue and starts the merge inside this same tool call — there is no turn between",
  "the verdict and the merge. A REJECTED verdict enqueues nothing and hands the",
  "findings back to the worker.",
].join("\n")

interface CommandResult {
  ok: boolean
  out: string
}

function git(directory: string, args: string[]): CommandResult {
  try {
    const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd: directory, stdout: "pipe", stderr: "pipe" })
    return {
      ok: result.exitCode === 0,
      out: new TextDecoder().decode(result.exitCode === 0 ? result.stdout : result.stderr).trim(),
    }
  } catch (error) {
    return { ok: false, out: error instanceof Error ? error.message : String(error) }
  }
}

/** The primary worktree root for a directory, including a linked worktree. */
function primaryRoot(directory: string): string | undefined {
  const common = git(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  if (!common.ok || !common.out) return undefined
  return path.dirname(common.out)
}

function modelOf(info: Agent.Info | undefined): string | undefined {
  if (!info?.model) return undefined
  return `${info.model.providerID}/${info.model.modelID}`
}

function failure(message: string): Tool.ExecuteResult {
  return {
    title: "Review verdict not recorded",
    metadata: { ok: false },
    output: [`❌ Review verdict NOT recorded.`, message].join("\n"),
  }
}

/** The durable run id of the roadmap run this reviewer session belongs to. */
function runOfSession(
  sessions: Session.Interface,
  sessionID: Session.Info["id"],
): Effect.Effect<string | undefined> {
  return Effect.gen(function* () {
    let cursor: Session.Info["id"] | undefined = sessionID
    for (let depth = 0; cursor && depth < 8; depth += 1) {
      const run = Autopilot.metricsRunId(GoalService.get(cursor))
      if (run) return run
      const info: Session.Info | undefined = yield* sessions
        .get(cursor)
        .pipe(Effect.catch(() => Effect.succeed(undefined)))
      cursor = info?.parentID
    }
    return undefined
  })
}

export const ReviewVerdictTool = Tool.define(
  "review_verdict",
  Effect.gen(function* () {
    const agents = yield* Agent.Service
    const config = yield* Config.Service
    const sessions = yield* Session.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context): Effect.Effect<Tool.ExecuteResult> =>
        Effect.gen(function* () {
          if (ctx.agent !== "reviewer") {
            return failure(`review_verdict is reviewer-only; this session is "${ctx.agent}".`)
          }
          const instance = yield* InstanceState.context
          const directory = instance.directory
          const root = primaryRoot(directory)
          if (!root) return failure(`could not resolve the primary repository root from ${directory}.`)

          const cfg = yield* config.get()
          const settings = resolveReviewQualitySettings({
            ...(cfg.review?.quality?.sample_every !== undefined
              ? { sample_every: cfg.review.quality.sample_every }
              : {}),
            ...(cfg.review?.quality?.precision_threshold !== undefined
              ? { precision_threshold: cfg.review.quality.precision_threshold }
              : {}),
          })
          const run = yield* runOfSession(sessions, ctx.sessionID)

          const reviewerAgent = yield* agents.get("reviewer")
          const extra = ctx.extra?.model as { providerID?: string; id?: string } | undefined
          const sessionModel = extra?.providerID && extra.id ? `${extra.providerID}/${extra.id}` : undefined
          const reviewerModel = sessionModel ?? modelOf(reviewerAgent)
          if (!reviewerModel) return failure(`the reviewer model could not be resolved.`)

          const ac: AcEvidence[] = (params.ac ?? []).map((entry) => ({
            id: entry.id,
            status: entry.status,
            evidence: entry.evidence,
          }))
          const checks: DomainCheck[] = (params.checks ?? []).map((entry) => ({
            id: entry.id,
            status: entry.status,
            evidence: entry.evidence,
          }))
          const failedEvidence = [
            ...ac.filter((entry) => entry.status === "fail").map((entry) => `AC ${entry.id}: ${entry.evidence}`),
            ...checks.filter((entry) => entry.status === "fail").map((entry) => `check ${entry.id}: ${entry.evidence}`),
          ]

          // ── Adversarial re-review record ────────────────────────────────
          // A sampled approval gets a second look from a different model. This
          // branch records that look; it never writes a merge proof and never
          // queues anything, because the item was already accepted.
          if (params.adversarial_of) {
            const target = normalizeID(params.adversarial_of)
            if (!target) return failure(`invalid adversarial feature id: ${JSON.stringify(params.adversarial_of)}`)
            if (!run) {
              return failure(
                "an adversarial re-review can only be recorded inside a roadmap run; no run id reaches this session.",
              )
            }
            const findings = [...(params.findings ?? []), ...failedEvidence]
            const recorded = recordAdversarialReview({
              root,
              run,
              item: target,
              reviewerModel,
              verdict: params.verdict,
              findings,
            })
            if (!recorded.ok) return failure(recorded.error)
            const log = loadReviewQuality(root, run)
            const quality = summarizeReviewQuality({
              run,
              events: log.events,
              invalid: log.invalid,
              threshold: settings.precisionThreshold,
            })
            const ticket = openReviewQualityTicket({ root, summary: quality })
            return {
              title: `Adversarial re-review ${params.verdict} — ${target}`,
              metadata: {
                ok: true,
                feature: target,
                adversarial: true,
                run,
                reviewerModel,
                precision: quality.precision,
              },
              output: [
                `Adversarial re-review recorded for "${target}": ${params.verdict} by ${reviewerModel} (first reviewer: ${recorded.event.first_reviewer_model}).`,
                ...(recorded.event.findings.length > 0 ? ["confirmed findings:", ...recorded.event.findings.map((line) => `  - ${line}`)] : []),
                renderReviewQuality(quality),
                ...(ticket.opened ? [`review-quality ticket opened: ${ticket.path}`] : []),
                ...(ticket.error ? [`review-quality ticket NOT opened: ${ticket.error}`] : []),
              ].join("\n"),
            }
          }

          const feature = normalizeID(params.feature)
          if (!feature) return failure(`invalid feature id: ${JSON.stringify(params.feature)}`)
          const base = path.basename(directory)
          if (feature !== base) {
            return failure(
              `the feature id "${feature}" does not match this worktree (${base}); run review_verdict inside the item's task worktree.`,
            )
          }

          // The reviewed tree is the worktree CONTENT (committed or not), because
          // that is what `finish` will commit and rebase. Reading it through a
          // temporary index means review does not require a commit first.
          const tree = worktreeTree(directory)
          if (!tree.ok) return failure(tree.error)
          const reviewedTree = tree.tree

          const changed = changedPathsSince(directory, root)
          if (!changed.ok) return failure(changed.error)
          const changedPaths = changed.paths

          const required = requiredDomainChecks(changedPaths)
          const coverage = validateDomainChecks(checks, required)
          if (!coverage.ok) return failure(coverage.error)

          const worker = yield* agents.get("worker")
          const authorModel = modelOf(worker)
          if (!authorModel) return failure(`the worker agent has no model configured, so cross-model review cannot be proven.`)

          const review: ReviewSection = {
            verdict: params.verdict,
            reviewer: { agent: ctx.agent, model: reviewerModel },
            author: { agent: "worker", model: authorModel },
            reviewed_tree: reviewedTree,
            ac,
            checks,
            at: new Date().toISOString(),
          }
          // The evidence gate runs BEFORE the review section is written: an
          // APPROVED verdict with an empty/failed AC list or a self-review is
          // not a weaker proof, it is no proof at all.
          if (params.verdict === "APPROVED") {
            const approval = validateReviewForApproval(review)
            if (!approval.ok) return failure(approval.error)
          }
          const written = writeReviewSection(root, feature, review)
          if (!written.ok) return failure(written.error)

          // The run report records every verdict and the sampling decision. A
          // manual review outside a run records nothing — there is no run to
          // measure.
          const recorded =
            run === undefined
              ? undefined
              : recordReviewVerdict({
                  root,
                  run,
                  item: feature,
                  verdict: params.verdict,
                  reviewerModel,
                  authorModel,
                  reviewedTree,
                  requiredChecks: required.map((entry) => entry.id),
                  settings,
                })
          if (recorded && !recorded.ok) {
            return failure(`the review was written, but the run record failed: ${recorded.error}`)
          }

          // The run report must see the verdict. Without these writes a merged
          // item showed as "review not run, approve not run" in `roadmap
          // metrics`, so the report contradicted the merge artifacts.
          if (run) {
            const sink = createFileMetricsSink({ root, run })
            for (const update of verdictPhaseUpdates(params.verdict)) sink.record({ ...update, item: feature })
          }

          // The verdict is the trigger. APPROVED enters the durable global merge
          // queue. ADR-027: inside a roadmap run the drain runs at the harness
          // turn boundary, NOT inside this reviewer tool call — cancelling the
          // reviewer (watchdog/Esc/restart) must never orphan a merge. A manual
          // review outside a run keeps the historical inline drain.
          // REJECTED records the findings and queues nothing.
          // A batch of two or more approved items gets the LLM integration
          // review inside the merge queue. A single item (or a batch with no
          // interaction surface) records a skip and spends nothing.
          const verdictRoadmap = roadmapMetadataFromConfig(cfg)
          const batchReview =
            params.verdict === "APPROVED"
              ? yield* Effect.promise(() =>
                  createProjectBatchReviewGate({
                    root,
                    settings: semanticSettingsFromConfig(cfg),
                  }),
                )
              : undefined
          const applied = yield* Effect.promise(() =>
            applyVerdict({
              root,
              id: feature,
              verdict: params.verdict,
              findings: failedEvidence,
              sessionID: ctx.sessionID,
              // In a roadmap run the harness turn boundary owns the drain (ADR-027).
              drain: run === undefined,
              ...(batchReview ? { batchReview } : {}),
              ...(verdictRoadmap ? { roadmap: verdictRoadmap } : {}),
            }),
          )

          const mergeLines =
            params.verdict === "REJECTED"
              ? [
                  "Nothing was queued or merged: the findings go back to the SAME worker for a fix, then a re-review.",
                ]
              : applied.outcome === "merged"
                ? [
                    `Merged into the trunk${applied.sha ? ` at ${applied.sha.slice(0, 12)}` : ""} with no model turn between the verdict and the merge.`,
                    "Merge gate ran inside the merge; completion-audit remains the final gate before the item becomes done.",
                  ]
                : applied.outcome === "queued"
                  ? [
                      "The item is in the global merge queue and will merge right after the merge in flight; no model turn is needed.",
                    ]
                  : applied.outcome === "failed"
                    ? [
                        "The merge queue isolated this item: the verified stack failed under its own verify directives, so it was not merged.",
                        applied.error ?? "",
                        "Fix it in the worktree, then review and approve it again; the green branches before it are already in the trunk.",
                      ]
                    : applied.outcome === "stopped"
                    ? applied.reason === "drift"
                      ? [
                          "Auto-merge stopped (drift): the TRUNK changed outside the roadmap metadata; nothing was merged and the worktree is untouched.",
                          applied.error ?? "",
                          "Fix the trunk, not the worktree. The review verdict is still valid — re-review only if the reviewed code itself changed.",
                          applied.repeat
                            ? "This is the SAME blocker as the previous attempt: do not retry the merge — escalate to the human."
                            : "Restore the stage anchor or move those commits to their own branch, then the queued merge can proceed.",
                        ]
                      : [
                          `Auto-merge stopped (${applied.reason ?? "blocked"}); the worktree and branch were kept.`,
                          ...(applied.conflicts?.length ? [`conflicted files: ${applied.conflicts.join(", ")}`] : []),
                          applied.error ?? "",
                          "Resolve it in the worktree, then re-review; force-merge does not exist.",
                        ]
                    : [
                        `Auto-merge refused the verdict (${applied.outcome}); nothing was merged.`,
                        applied.error ?? "",
                        "Re-run the reviewer on the current tree — a verdict for other code must not merge.",
                      ]

          const samplingLines =
            recorded && recorded.event.verdict === "APPROVED"
              ? recorded.sample.sampled
                ? [
                    `review quality: approval #${recorded.acceptedIndex} SAMPLED for adversarial re-review (${recorded.sample.reasons.join(", ")}).`,
                    `Re-review the merged diff on a model other than ${reviewerModel} and record it with review_verdict(adversarial_of="${feature}").`,
                  ]
                : [
                    `review quality: approval #${recorded.acceptedIndex} not sampled (every ${settings.sampleEvery}-th + all high-risk domains).`,
                  ]
              : []

          const lines = [
            `Review verdict recorded for "${feature}": ${params.verdict}.`,
            `reviewed_tree: ${reviewedTree.slice(0, 12)} (the merge must land exactly this tree)`,
            `reviewer: ${reviewerModel} · author: ${authorModel}`,
            `changed paths: ${changedPaths.length === 0 ? "(none — root commit?)" : changedPaths.join(", ")}`,
            `required domain checks: ${required.length === 0 ? "(none)" : required.map((item) => item.id).join(", ")}`,
            ...samplingLines,
            ...mergeLines.filter(Boolean),
            ...(applied.audit ? ["", "COMPLETION AUDIT (after the queue drained, over every merge it landed):", applied.audit] : []),
          ]
          return {
            title: `Review ${params.verdict} — ${feature}`,
            metadata: {
              ok: true,
              feature,
              verdict: params.verdict,
              reviewedTree,
              autoMerge: {
                outcome: applied.outcome,
                merged: applied.merged,
                ...(applied.sha ? { sha: applied.sha } : {}),
              },
            },
            output: lines.join("\n"),
          }
        }),
    }
  }),
)
