import path from "node:path"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { formatResult, readRoadmapFile, run } from "@/nocowboy/roadmap/audit"
import { resolveAuditMode } from "@/nocowboy/roadmap/audit-scope"
import { Autopilot } from "@/nocowboy/session/autopilot"

/** The canonical 0-LLM whole-roadmap gate: promotes merged work or returns it. */
export const COMPLETION_AUDIT_DESCRIBE =
  "completion audit (0 LLM): verify the merged trunk and promote or return every merged item"

export const CompletionAuditCommand = cmd({
  command: "completion-audit",
  describe: COMPLETION_AUDIT_DESCRIBE,
  builder: (y: Argv) =>
    y
      .option("root", { type: "string", describe: "project root; defaults to the current directory" })
      .option("scope", {
        type: "string",
        choices: ["completion", "scoped", "full"],
        describe:
          "default: the plan decides (scoped while work is startable, completion at drain). completion: merged work + one-hop (promotes); scoped: dependency boundary only; full: whole roadmap and archive",
      })
      .option("force", {
        type: "boolean",
        default: false,
        describe: "run a promoting scope even while startable work remains (deliberate override)",
      })
      .option("command", { type: "string", describe: "verifier command; defaults to the project's roadmap verifier" })
      .option("timeout-ms", { type: "number", describe: "wall-clock ceiling (default 30 min, max 60 min)" })
      .option("json", { type: "boolean", default: false, describe: "output the run as JSON" }),
  handler: async (args: {
    root?: string
    scope?: string
    force?: boolean
    command?: string
    timeoutMs?: number
    json: boolean
  }) => {
    const root = path.resolve(args.root ?? process.cwd())
    const requested = args.scope === "scoped" || args.scope === "full" || args.scope === "completion" ? args.scope : undefined
    // The same drain gate as the tool and `runIfDue`: a promoting sweep runs
    // only when the plan has nothing left to start, unless force says otherwise.
    const roadmap = readRoadmapFile(root)
    const decision = roadmap.error
      // No readable plan: `run` reports that error itself. Never fall back to a
      // promoting sweep on a plan we could not read.
      ? ({ ok: true, mode: requested ?? "scoped" } as const)
      : resolveAuditMode({
          requested,
          force: args.force === true,
          actionable: Autopilot.roadmapSummaryFrom(roadmap.json).actionable,
        })
    if (!decision.ok) {
      process.stderr.write(decision.reason + "\n")
      process.exitCode = 1
      return
    }
    if ("note" in decision && decision.note) process.stderr.write(decision.note + "\n")
    const result = await run({
      root,
      ...(decision.mode ? { mode: decision.mode } : {}),
      ...(args.command ? { command: args.command } : {}),
      ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      ...(args.json ? {} : { onProgress: (line: string) => process.stdout.write(line) }),
    })
    process.stdout.write((args.json ? JSON.stringify(result, null, 2) : formatResult(result, { root })) + "\n")
    if (!result.ok) process.exitCode = 1
  },
})
