import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { runScan } from "./audit"

/** The canonical 0-LLM scanner: rules, graph, packs, assets and coverage. */
export const SCAN_DESCRIBE = "deterministic scan (0 LLM): rules, graph, packs, assets and coverage — not an audit"

export const ScanCommand = cmd({
  command: "scan [mode]",
  describe: SCAN_DESCRIBE,
  builder: (y: Argv) =>
    y
      .positional("mode", {
        type: "string",
        default: "full",
        choices: ["full", "diff"],
        describe: "full tree, or changed files and their one-hop zone",
      })
      .option("root", { type: "string", describe: "project root; defaults to the current directory" })
      .option("changed", { type: "string", describe: "comma-separated changed files (diff mode)" })
      .option("language", { type: "string", describe: "limit the scan to one language or extension" })
      .option("baseline", { type: "string", describe: "baseline file; defaults to the scripts baseline" })
      .option("seen", { type: "string", describe: "seen-state file; defaults to .nocowboy/audit/seen.json" })
      .option("gate", { type: "boolean", default: false, describe: "diff mode: exit 2 when a changed file could not be examined" })
      .option("json", { type: "boolean", default: false, describe: "output the scan as JSON" }),
  handler: async (args: {
    mode: string
    root?: string
    changed?: string
    language?: string
    baseline?: string
    seen?: string
    gate: boolean
    json: boolean
  }) => {
    const code = await runScan({
      ...(args.root ? { root: args.root } : {}),
      mode: args.mode === "diff" ? "diff" : "full",
      ...(args.changed ? { changed: args.changed } : {}),
      ...(args.language ? { language: args.language } : {}),
      ...(args.baseline ? { baseline: args.baseline } : {}),
      ...(args.seen ? { seen: args.seen } : {}),
      gate: args.gate,
      json: args.json,
    })
    if (code !== 0) process.exitCode = code
  },
})
