# Full audit report: the same artifact at any moment, not only at release

**ID:** `audit-full-report`
**Status:** `in_review`
**Version:** `v1.25.0`

## What it does

Before this item the only published artifact was the release report
(`docs/releases/<version>-audit.md`). The audit button needs the same report at
any moment. `audit full --report` now writes the full report without a release:

```sh
nocowboy audit full --report --date 2026-11-07
# or, through the repository script:
bun run audit:full-report --date 2026-11-07
```

The default artifact is `docs/audit/<date>-audit.md`. `--out <path>` (CLI) and
`--output <path>` (script) override it. The report contains:

- **Run summary** — findings, confirmed/hypothesis split, unchecked domains,
  graph scope.
- **Findings by language, rule and domain** — a domain is the first segment of
  a rule id (`graph/dead-exports` → `graph`,
  `language/typescript/ts-throw-literal` → `language`), so the report shows
  detector families as well as individual rules.
- **Confirmed / hypothesis / unchecked** — proof level is explicit; an
  unchecked zone is never reported as clean.
- **Baseline and shrink** — graph/workflow/boundary entries before/after, fixed
  ids, top rules and ages, and the release budget verdict.
- **Precision** — clean-corpus hits/confirmed/false per rule.
- **Adversarial verification** — confirmed/rejected/unverified when
  `--attestations <file>` is supplied; otherwise it says it was not run.
- **Cost and latency** — deterministic cost measures (source files, graph
  files, structured AST files, detector families, baseline entries, corpus
  cases, findings) plus the latency policy.
- **Reproduction** — the exact command, version, date and baseline ref.

## One renderer, two variants

`release-report.ts` now owns one builder (`buildAuditReport`) and one renderer
(`renderAuditReport`). `buildReleaseReport` is a thin wrapper that selects the
release variant, so a section added for the release artifact is present in the
on-demand report and vice versa. Only the title, the default path and the
sidecar default differ.

## Determinism

The date is `--date`, the last commit date, or `SOURCE_DATE_EPOCH`; the report
never reads the wall clock. Measured durations are excluded from both the
markdown and the JSON sidecar:

- the graph summary in the report model carries counts only (no `durationMs`);
- the shrink "age" is computed from the explicit report date;
- the latency section states that measured wall-clock latency is not rendered
  because it would break the byte-for-byte guarantee.

Two runs with the same commit, date and inputs produce identical markdown, JSON
and SARIF. This was verified on the real tree, not only with fixtures.

## Sidecars

The full variant writes two machine-readable artifacts next to the markdown:

| Path | Content |
|------|---------|
| `docs/audit/<date>-audit.json` | the report model (findings, sections, detectors, precision, adversarial, cost, command) |
| `docs/audit/<date>-audit.sarif.json` | SARIF 2.1.0 of every reported finding, with the report identity in `runs[0].properties.audit` |

The release variant keeps its historical single-file behaviour; the shared
builder accepts `sidecars: true` if a release ever wants them.

## Where it lives

| Path | Responsibility |
|------|----------------|
| `packages/opencode/src/nocowboy/audit/release-report.ts` | shared report model, renderer, sidecar writer, both variants |
| `packages/opencode/src/cli/cmd/audit.ts` | `audit full --report [--date] [--out] [--attestations]` |
| `scripts/audit-full-report.ts` | script entry point (`bun run audit:full-report`) |
| `package.json` | `audit:full-report` script |
| `packages/opencode/test/nocowboy/audit/full-report.test.ts` | sections, determinism, sidecars, custom output |
| `packages/opencode/test/nocowboy/audit/cli.test.ts` | end-to-end `audit full --report` |

`audit full --report` reuses the workflow result it already computed; the
report builder accepts that result through its injectable `runWorkflow`, so one
command runs one audit.

## Verification

From the worktree root:

```sh
bun run typecheck
bun run --cwd packages/opencode test audit
```

Results:

- `bun run typecheck` — 14/14 packages successful (nocowboy-tui executed, 13
  cache hits), 0 errors.
- `bun run --cwd packages/opencode test audit` — 40/40 files passed (one
  timing-sensitive graph test passed on retry; not related to this change).
- `bun run audit:full-report --date 2026-11-07 --output /tmp/nocowboy/final-a.md`
  — wrote 1420 finding(s) / 278 confirmed, plus JSON and SARIF sidecars in
  56 s.
- A second run to a different path produced byte-identical markdown, JSON and
  SARIF (`cmp` on all three).

## Residual risks

- Measured wall-clock latency is not in the artifact by design. A caller that
  needs timings must read the runner log; the report only carries deterministic
  work measures.
- `docs/audit/` is generated output. The implementation writes it on demand; it
  is not committed by this item, so a stale checked-in report cannot drift from
  the code.
- The report version comes from `packages/opencode/package.json`. An on-demand
  report between releases names the current package version, not the next
  release tag.
