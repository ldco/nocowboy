# Audit Quality Gate

> Status: in review (v1.27.0). Roadmap id: `audit-quality-gate`.

## Description
A release-blocking, zero-LLM measurement of the audit's own quality. Before this
item the audit could report findings, but nothing proved that its detectors were
*measured*: a domain could be declared ready without evidence that it is neither
silent nor noisy. The gate turns the deterministic semantic corpus into a
verdict per domain and per StackPack.

Metrics (all derived from `SemanticCorpusReport`, injected reference agent — no
model call):

- `precision = 1 - FPSR` (higher is better),
- `recall = caught / expected` (higher is better, `1 - DER`),
- `FPSR = falsePositives / findings` (lower is better).

Floors in `DEFAULT_QUALITY_TARGETS`: precision ≥ 0.5, recall ≥ 0.8, FPSR ≤ 0.5.
They are explicit floors, not an aspiration inferred from the current numbers — a
target read from the run it gates would let any score pass. A project raises the
bar with `.nocowboy/audit-quality.json`; `parseQualityTargets` is strict (object,
numbers, each 0..1) and refuses a malformed file instead of silently loosening
the gate.

Two verdicts are combined:

1. **Floors** — `evaluateQualityGate(report, targets)` returns `ok` plus the
   per-scope results (`overall`, `domains`, `stacks`) and a named `problems`
   list. A scope below a floor blocks the release and is named in the output.
2. **Trend** — when the gate is armed, the run is recorded through
   `SemanticCorpusTrend`; a drop against the persisted trend is reported as
   `regressed` and blocks too. `--no-gate` skips the trend write and only
   informs (exit 0), which is what a read-only report run uses.

Output: `renderQualityGate` for humans, `toQualityGateJson` for CI.

## Key files
- `packages/opencode/src/nocowboy/audit/quality-gate.ts` — `evaluateQualityGate`, `parseQualityTargets`, `renderQualityGate`, `toQualityGateJson`, `DEFAULT_QUALITY_TARGETS`
- `packages/opencode/src/nocowboy/audit/quality-gate/index.ts` — stable barrel (the path the roadmap verify directive addresses)
- `packages/opencode/src/nocowboy/audit/semantic/corpus/metrics.ts` — the counter source (`deriveSemanticMetrics`)
- `packages/opencode/src/cli/cmd/audit.ts` — `runQualityGate` and the `nocowboy audit quality-gate` command
- `packages/opencode/test/nocowboy/audit/quality-gate/quality-gate.test.ts`

## Verification
- `cd packages/opencode && bun run test test/nocowboy/audit/quality-gate/` — 1
  file, 4 tests pass: per-domain and per-StackPack measurement, a below-target
  scope blocks and is named, the CLI gates on the targets file and updates the
  trend, threshold overrides are strict.
- `cd packages/opencode && bun run audit:quality-gate --no-gate` — PASS:
  overall 51 case(s), precision 90.3 %, recall 100.0 %, FPSR 9.7 %; six domain
  scopes (api-db, code-quality, devops, legal, logic, security) and 24
  StackPack/harness scopes. Exit 0 in inform mode.
- `bun run typecheck` — clean.
- File existence: `audit/quality-gate/index.ts`, `docs/features/audit-quality-gate.md`.

## Honest limitations
- The gate measures whatever the semantic corpus covers. Today that is six
  domains and the stack targets listed in the run above (server frameworks,
  infra, library/SDK, MCP, CLI, self-audit). There is **no** dedicated
  mobile corpus (Capacitor/Flutter/React Native) and **no** Rust-GUI corpus
  (egui/iced/slint/Dioxus/Leptos); a scope without cases reports `n/a` and is
  not silently counted as clean. That part of the item's acceptance criteria is
  therefore not delivered here.
- The gate quality itself is measured per scope; a scope with zero cases cannot
  fail a floor. Treat `n/a` as "unchecked", never as "pass".
- CI wiring is the CLI exit code (`nocowboy audit quality-gate`); the release
  preflight calls the same `runQualityGate`, so a local run and CI cannot
  disagree.
