import type { Argv } from "yargs"

function projectBasicOptions<T>(y: Argv<T>) {
  return y
    .option("root", { type: "string", describe: "project root; defaults to the current directory" })
    .option("language", { type: "string", describe: "limit the run to one language or extension" })
    .option("baseline", { type: "string", describe: "baseline file; defaults to scripts/audit-baseline.json" })
    .option("seen", { type: "string", describe: "seen-state file; defaults to .nocowboy/audit/seen.json" })
    .option("update-baseline", {
      type: "boolean",
      default: false,
      describe: "accept the current findings into the workflow baseline (requires --reason)",
    })
    .option("reason", {
      type: "string",
      describe: "why the baseline growth is accepted; mandatory with --update-baseline",
    })
    .option("owner", {
      type: "string",
      describe: "accountable owner for the accepted ids; defaults to the notes store owner",
    })
    .option("expires", {
      type: "string",
      describe: "ISO expiry (YYYY-MM-DD) for the accepted ids; defaults to the notes store expiry",
    })
    .option("json", { type: "boolean", default: false, describe: "output the run as JSON" })
    .option("report", {
      type: "boolean",
      default: false,
      describe: "write docs/audit/<date>-project-audit.md from this run",
    })
    .option("out", {
      type: "string",
      describe: "report artifact path; defaults to docs/audit/<date>-project-audit.md",
    })
    .option("date", { type: "string", describe: "deterministic report date (YYYY-MM-DD); defaults to the last commit date" })
    .option("audit", {
      type: "boolean",
      default: true,
      describe: "run the agent audit (default; --no-audit is a scan-only debug run)",
    })
    .option("semantic", {
      type: "boolean",
      default: false,
      describe: "alias for --audit, retained for one release",
    })
    .option("semantic-output", {
      type: "string",
      describe: "offline override: read semantic verdicts from this file instead of running the model",
    })
}

function projectOrchestratorOptions<T>(y: Argv<T>) {
  return y
    .option("attestations", {
      type: "string",
      describe: "independent verifier verdicts JSON file (adversarial section)",
    })
    .option("legal-attestations", {
      type: "string",
      describe: "152-FZ legal attestations JSON file (witness/date/reference per control)",
    })
    .option("ui-attestations", {
      type: "string",
      describe: "UI/UX manual-control attestations JSON file (witness/date/reference per control)",
    })
    .option("puppetmaster", {
      type: "boolean",
      default: false,
      describe: "run the PuppetMaster 4 profile (static + native gates) in the report (opt-in)",
    })
    .option("all", {
      type: "boolean",
      default: false,
      describe: "run every audit domain (project + completion) in one budgeted run",
    })
    .option("project", {
      type: "boolean",
      default: false,
      describe: "orchestrator: run only the project audit (rules + StackPacks + optional semantic/verifier)",
    })
    .option("completion", {
      type: "boolean",
      default: false,
      describe: "orchestrator: run only the completion audit (0 LLM; promotes merged work)",
    })
    .option("concurrency", { type: "number", describe: "orchestrator: domains that may run at once" })
    .option("max-duration-ms", { type: "number", describe: "orchestrator: wall-clock budget in milliseconds" })
    .option("max-tokens", { type: "number", describe: "orchestrator: token budget" })
    .option("max-cost-usd", { type: "number", describe: "orchestrator: USD budget" })
    .option("resume", {
      type: "boolean",
      describe: "orchestrator: resume completed domains from the checkpoint (default true)",
    })
}

/** Options of the project audit command, shared by `project-audit` and `audit project-audit`. */
export function projectAuditBuilder<T>(y: Argv<T>) {
  return projectOrchestratorOptions(projectBasicOptions(y))
}
