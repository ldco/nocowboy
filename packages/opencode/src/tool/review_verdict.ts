import { Effect, Schema } from "effect"
import path from "node:path"
import * as Tool from "./tool"
import { InstanceState } from "@/effect/instance-state"
import { Agent } from "@/agent/agent"
import { normalizeID } from "@/nocowboy/roadmap/id"
import {
  requiredDomainChecks,
  validateDomainChecks,
  worktreeTree,
  writeReviewSection,
  type AcEvidence,
  type DomainCheck,
  type ReviewSection,
} from "@/nocowboy/roadmap/merge-artifact"
import { applyVerdict } from "@/nocowboy/roadmap/auto-merge"

const EvidenceStatus = Schema.Literals(["pass", "fail", "n/a"])

const Parameters = Schema.Struct({
  feature: Schema.String.annotate({ description: "Roadmap item id; must match the worktree directory" }),
  verdict: Schema.Literals(["APPROVED", "REJECTED"]).annotate({ description: "APPROVED only when every AC and check is covered" }),
  ac: Schema.Array(
    Schema.Struct({
      id: Schema.String.annotate({ description: "Acceptance criterion id" }),
      status: EvidenceStatus,
      evidence: Schema.String.annotate({ description: "Why this status holds; never empty" }),
    }),
  ).annotate({ description: "Every acceptance criterion with its status and evidence" }),
  checks: Schema.Array(
    Schema.Struct({
      id: Schema.String.annotate({ description: "security | data | ui | infra | deps | architect_signoff" }),
      status: EvidenceStatus,
      evidence: Schema.String.annotate({ description: "Why this status holds; architect_signoff names alternatives and rollback" }),
    }),
  ).annotate({ description: "The minimal domain checklist for the changed paths" }),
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
  "acceptance criterion needs a status and a reason; an APPROVED verdict also needs",
  "the domain checks implied by the changed paths (a new dependency, schema or public",
  "API additionally needs `architect_signoff` with alternatives and a rollback).",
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
    const result = Bun.spawnSync(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" })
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

export const ReviewVerdictTool = Tool.define(
  "review_verdict",
  Effect.gen(function* () {
    const agents = yield* Agent.Service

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

          const rootHead = git(root, ["rev-parse", "HEAD"])
          if (!rootHead.ok || !rootHead.out) return failure(`could not resolve the trunk HEAD: ${rootHead.out}`)
          const mergeBase = git(directory, ["merge-base", "HEAD", rootHead.out])
          if (!mergeBase.ok || !mergeBase.out) {
            return failure(`could not find the merge base with the trunk: ${mergeBase.out}`)
          }
          const tracked = git(directory, ["diff", "--name-only", "--diff-filter=ACMRT", mergeBase.out])
          if (!tracked.ok) return failure(`could not compute the changed paths: ${tracked.out}`)
          const untracked = git(directory, ["ls-files", "--others", "--exclude-standard"])
          if (!untracked.ok) return failure(`could not list untracked files: ${untracked.out}`)
          const changedPaths = Array.from(
            new Set(
              `${tracked.out}\n${untracked.out}`
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean),
            ),
          )

          const ac: AcEvidence[] = params.ac.map((entry) => ({
            id: entry.id,
            status: entry.status,
            evidence: entry.evidence,
          }))
          const checks: DomainCheck[] = params.checks.map((entry) => ({
            id: entry.id,
            status: entry.status,
            evidence: entry.evidence,
          }))
          const required = requiredDomainChecks(changedPaths)
          const coverage = validateDomainChecks(checks, required)
          if (!coverage.ok) return failure(coverage.error)

          const worker = yield* agents.get("worker")
          const authorModel = modelOf(worker)
          if (!authorModel) return failure(`the worker agent has no model configured, so cross-model review cannot be proven.`)
          const extra = ctx.extra?.model as { providerID?: string; id?: string } | undefined
          const sessionModel = extra?.providerID && extra.id ? `${extra.providerID}/${extra.id}` : undefined
          const reviewerAgent = yield* agents.get("reviewer")
          const reviewerModel = sessionModel ?? modelOf(reviewerAgent)
          if (!reviewerModel) return failure(`the reviewer model could not be resolved.`)

          const review: ReviewSection = {
            verdict: params.verdict,
            reviewer: { agent: ctx.agent, model: reviewerModel },
            author: { agent: "worker", model: authorModel },
            reviewed_tree: reviewedTree,
            ac,
            checks,
            at: new Date().toISOString(),
          }
          const written = writeReviewSection(root, feature, review)
          if (!written.ok) return failure(written.error)

          // The verdict is the trigger. APPROVED goes straight into the global
          // merge queue and the drain runs here, inside the reviewer's tool
          // call: no conductor turn separates "review passed" from "merge
          // started". REJECTED records the findings and queues nothing.
          const findings = [
            ...ac.filter((entry) => entry.status === "fail").map((entry) => `AC ${entry.id}: ${entry.evidence}`),
            ...checks.filter((entry) => entry.status === "fail").map((entry) => `check ${entry.id}: ${entry.evidence}`),
          ]
          const applied = yield* Effect.promise(() =>
            applyVerdict({ root, id: feature, verdict: params.verdict, findings, sessionID: ctx.sessionID }),
          )

          const mergeLines =
            params.verdict === "REJECTED"
              ? [
                  "Nothing was queued or merged: the findings go back to the SAME worker for a fix, then a re-review.",
                ]
              : applied.outcome === "merged"
                ? [
                    `Merged into the trunk${applied.sha ? ` at ${applied.sha.slice(0, 12)}` : ""} with no model turn between the verdict and the merge.`,
                    "Audit #1 ran inside the merge; audit #2 remains the final gate before the item becomes done.",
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
                    ? [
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

          const lines = [
            `Review verdict recorded for "${feature}": ${params.verdict}.`,
            `reviewed_tree: ${reviewedTree.slice(0, 12)} (the merge must land exactly this tree)`,
            `reviewer: ${reviewerModel} · author: ${authorModel}`,
            `changed paths: ${changedPaths.length === 0 ? "(none — root commit?)" : changedPaths.join(", ")}`,
            `required domain checks: ${required.length === 0 ? "(none)" : required.map((item) => item.id).join(", ")}`,
            ...mergeLines.filter(Boolean),
            ...(applied.audit ? ["", "AUDIT #2 (after the queue drained, over every merge it landed):", applied.audit] : []),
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
