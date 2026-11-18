/**
 * Self-application audit reports.
 *
 * The audit is only credible if it is run on NoCowboy itself and the result is
 * published. This module turns one full audit run into a deterministic markdown
 * artifact with two entry variants:
 *
 *   - `release` — `docs/releases/<version>-audit.md`, the artifact published
 *     with a release (`packaging/publish.sh` calls it);
 *   - `full` — `docs/audit/<date>-audit.md`, the same report available at any
 *     moment, not only at release time.
 *
 * Both variants share one renderer (`renderAuditReport`): a section added for
 * one is present in the other, so the release artifact and the on-demand report
 * cannot drift. The report contains:
 *
 *   - run summary (scope, confirmed/hypothesis, unchecked domains);
 *   - findings by language, by rule and by rule domain;
 *   - findings by confidence and unchecked zones;
 *   - baseline counts, shrink (fixed ids, top rules, age) and the budget verdict
 *     for graph, workflow and boundary;
 *   - clean-corpus precision (hits/confirmed/false per rule);
 *   - adversarial verification verdicts when an attestation file is supplied;
 *   - deterministic cost measures and the latency policy;
 *   - the exact command that reproduces the report.
 *
 * Determinism: the date is an explicit input (`--date`), the last commit date,
 * or `SOURCE_DATE_EPOCH`. The report never reads the clock, excludes measured
 * wall-clock durations, and a second run on the same inputs produces the same
 * bytes. The version is an explicit input or `packages/opencode/package.json`.
 *
 * The full variant also writes JSON and SARIF sidecars next to the markdown, so
 * a dashboard or code-scanning upload does not need to re-run the audit.
 *
 * The baseline reference (`--baseline-ref`) is what makes the shrink section
 * reproducible after the baseline was already pruned: the "before" counts and
 * the fixed ids are read from that git revision, not from the current file.
 */

import { renderAuditProof } from "./sandbox/proof"
import type { AuditProof } from "./sandbox/proof"

export {
  compareCodepoints,
  defaultGitText,
  markdownCell,
  renderMarkdownDocument,
  renderMarkdownTable,
  resolveReportDate,
} from "./markdown"
export type { AuditReportReview } from "./release/types/data"
export { readReleaseVersion } from "./release/collect/baseline"
export { reportTitleFor } from "./release/render/labels"
export type { ReleaseReportDeps, AuditReportOptions, ReleaseReportOptions } from "./release/types/options"
export { buildAuditReport, buildReleaseReport } from "./release/assemble"
export {
  completionReportPath,
  fullReportPath,
  releaseAttestationPath,
  releaseReportPath,
  reproductionCommand,
  writeAuditSidecars,
} from "./release/paths"
