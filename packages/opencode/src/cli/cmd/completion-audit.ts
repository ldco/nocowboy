import path from "node:path"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { formatResult, run } from "@/nocowboy/roadmap/audit"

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
        default: "completion",
        choices: ["completion", "scoped", "full"],
        describe: "completion: merged work + one-hop (promotes); scoped: dependency boundary only; full: whole roadmap and archive",
      })
      .option("command", { type: "string", describe: "verifier command; defaults to the project's roadmap verifier" })
      .option("timeout-ms", { type: "number", describe: "wall-clock ceiling (default 30 min, max 60 min)" })
      .option("json", { type: "boolean", default: false, describe: "output the run as JSON" }),
  handler: async (args: { root?: string; scope: string; command?: string; timeoutMs?: number; json: boolean }) => {
    const root = path.resolve(args.root ?? process.cwd())
    const scope = args.scope === "scoped" || args.scope === "full" ? args.scope : "completion"
    const result = await run({
      root,
      mode: scope,
      ...(args.command ? { command: args.command } : {}),
      ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      ...(args.json ? {} : { onProgress: (line: string) => process.stdout.write(line) }),
    })
    process.stdout.write((args.json ? JSON.stringify(result, null, 2) : formatResult(result, { root })) + "\n")
    if (!result.ok) process.exitCode = 1
  },
})
