// `roadmap import` command — NC-4 headless backlog ingestion.
//
// Kept out of roadmap.ts so that file stays at its baseline size: this is the
// headless channel (operator marker file) that the TUI memory-token does not
// cover. Splitting the guard, not weakening it.
import { EOL } from "os"
import { commitBacklogImport, formatImportResult, importBacklog } from "@/nocowboy/roadmap/backlog-import"
import { cliImportRefusal, consumeBacklogImportFileApproval } from "@/nocowboy/roadmap/backlog-import-guard"
import { formatBacklogScope, parseBacklogScope } from "@/nocowboy/roadmap/backlog-scope"

/** yargs `.command()` descriptor for `yamada` independent of the routing file. */
export function roadmapImportCommand(projectRoot: string) {
  return {
    command: "import",
    describe: "add new items from docs/backlog/ to docs/roadmap.json and move them to backlog/working/",
    builder: (y: any) =>
      y.option("approval", {
        type: "string",
        describe:
          "path to a one-shot operator marker file (NC-4 headless channel). Without it, import is refused exactly as before.",
      }).option("scope", {
        type: "string",
        describe: "backlog scope to import (all | files | dir:<version>); default all",
      }),
    handler: (args: any) => {
      // The CLI path is closed by default, not gated: a pty wrapper defeats a
      // TTY check (`script -qec …`), so a scripted caller could answer the
      // confirmation. The TUI control and an operator-made marker file are the
      // only entry points. The marker is one-shot, short-lived and bound to the
      // confirmed scope — the same contract as the TUI token.
      if (!args.approval) {
        process.stderr.write(cliImportRefusal() + EOL)
        process.exit(1)
      }
      const scope = typeof args.scope === "string" && args.scope ? args.scope : "all"
      const parsed = parseBacklogScope(scope)
      const markerScope = formatBacklogScope(parsed)
      const confirmed = consumeBacklogImportFileApproval(args.approval, markerScope)
      if (!confirmed.ok) {
        process.stderr.write(
          `Backlog ingestion rejected: ${confirmed.reason}. Create a fresh marker with the exact scope and re-run within ${120} s.${EOL}`,
        )
        process.exit(1)
      }
      try {
        const result = importBacklog(projectRoot, parsed)
        if (!result.ok) {
          process.stderr.write(formatImportResult(result) + EOL)
          process.exit(1)
        }
        const commit = commitBacklogImport(projectRoot, result.sources)
        process.stdout.write(formatImportResult(result) + EOL)
        if (commit.error) process.stderr.write(`Import commit: ${commit.error}${EOL}`)
      } catch (error) {
        process.stderr.write(`Import failed: ${(error as Error).message}${EOL}`)
        process.exit(1)
      }
      process.exit(0)
    },
  }
}
