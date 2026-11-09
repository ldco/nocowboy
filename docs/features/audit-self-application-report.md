# Self-application: the audit on NoCowboy itself as a release artifact

**ID:** `audit-self-application-report`
**Status:** `merged`
**Version:** `v1.24.0`

## What it does

The audit platform now proves itself on its own repository at release time.
Instead of a private baseline and fixture-only confidence, every release ships
a public report generated from a full run on the trunk:

- **Findings by language and rule** — which rule fires where, with the
  confirmed/hypothesis split and the unchecked coverage zones.
- **Baseline shrink** — the tracked graph, workflow and boundary baselines
  against their budget: how many entries remain, what was fixed, and the top
  rules that still own entries.
- **Precision** — the clean-corpus result per blocking rule (hits, confirmed,
  false positives, downgrades).
- **Adversarial verification** — confirmed/rejected claims from an independent
  verifier when attestations are supplied.
- **Reproduction** — the exact command, version, date and baseline ref; the
  report reads no clock and no local seen-state.

The artifact is `docs/releases/<version>-audit.md`, written by one command and
generated during the release path, so a local run and the published report
cannot drift.

## Where it lives

| Path | Responsibility |
|------|----------------|
| `packages/opencode/src/nocowboy/audit/release-report.ts` | build the report model + markdown rendering |
| `packages/opencode/src/cli/cmd/audit.ts` | `audit release-report` subcommand |
| `scripts/audit-release-report.ts` | CLI entry point (`bun run audit:release-report`) |
| `docs/releases/<version>-audit.md` | the published artifact |
| `packaging/publish.sh` | generates the artifact during release |

## The repository-level fixes this item needed

Reaching the release budget was not a baseline edit. The shrink came from
fixing the audit's own false positives and real defects:

- **Dead exports / unreachable symbols.** The graph now knows a package's
  public surface (`package.json` `exports`, `main`, `types`; wildcard maps are
  deliberately ignored) and JSX elements are component calls. A value reference
  (callback, prop, array member, return value) is proof of reachability, so a
  component that is only rendered or forwarded is no longer "unreachable".
  Tests pin both directions: a public entry export is not dead, a genuinely
  unreachable internal symbol still is.
- **Language rules no longer flag their own documentation.** The matcher masks
  string/template text, comments and regex bodies before a rule runs, so quoted
  `bad`/`good` examples no longer count as code.
- **Real defects fixed** (not accepted into the baseline):
  `Bun.Transpiler` instead of `new Function` in the service-worker build,
  `replaceChildren()` instead of `innerHTML = ""`, typed globals instead of
  `@ts-ignore` for `AI_SDK_LOG_WARNINGS`, a typed `models-snapshot` import, a
  typed `@parcel/watcher/wrapper` import, a typed plugin publish exports map,
  and 56 Storybook `@ts-nocheck` suppressions removed with a clean typecheck.
  63 suppressions removed in total.

## Baseline after the shrink

| baseline | before | target (−10%) | after |
|---|---:|---:|---:|
| graph | 1658 | ≤1493 | **1359** |
| workflow | 1807 | ≤1627 | **1427** |
| boundary | 4 | ≤4 | **4** |

`bun run audit:budget --release-version 1.24.0` passes.

## Reproduce

```sh
bun run audit:release-report --version 1.24.0 --date 2026-11-07 --baseline-ref master
```

The command writes `docs/releases/1.24.0-audit.md`. `--json` prints the report
data without writing, `--attestations verdicts.json` fills the adversarial
section, `--output` overrides the artifact path.

## Verification

- `bun turbo typecheck --force` — 14/14 packages, 0 errors.
- `bun run test audit` — green, including the graph reachability tests.
- `bun run audit:budget --release-version 1.24.0` — OK.
- `bun scripts/audit-ci.ts --full` — PASS, no new confirmed finding.
- `bun run scripts/quality-ratchet.ts` — passed.

## Residual risks

- The reachability rules are stricter but still static: a symbol reached only
  through a runtime string dispatch is not seen. That is a deliberate boundary;
  a public entry export is the escape hatch.
- Removing `@ts-nocheck` from Storybook files was validated by the repository
  typecheck, not by rendering every story.
- Baselines were pruned only for ids whose finding no longer occurs; a finding
  that still fires stays in the baseline and in the report.

## Audit #2 re-verification (2026-11-09)

The item was re-opened by a failing audit #2. The real cause was a harness bug:
the merge queue compiled `{ "type": "test" }` verify directives to a root-cwd
`bun test`, which the repository's `bunfig.toml` test-root guard
(`./do-not-run-tests-from-root`) refuses. `11d55d5a14` changed the directives to
the `cd packages/<pkg> && bun test <path>` form, and the three directives of this
item now pass from the worktree root. This section re-proves every acceptance
criterion on the current trunk rather than trusting the 1.24.0 report.

### AC1 — one command produces the report

The root `package.json` script `audit:release-report` runs
`scripts/audit-release-report.ts`; `--output` redirects the artifact:

```sh
bun run audit:release-report --version 1.24.0 --date 2026-11-09 \
  --baseline-ref caa28469d6 --output /tmp/nocowboy/1.24.0-audit.recheck.md
```

Output of the proof run that completed (2026-11-09, HEAD `74749ead76`):

```
audit release-report: wrote /tmp/nocowboy/1.24.0-audit.recheck.md (2051 finding(s), 91 confirmed)
```

Run summary and the tables the release needs, quoted from that artifact:

```
Findings: 2051 (confirmed 91, hypothesis 1960, confirmed share 4.4%)
Graph: 3068 source file(s), 3064 with structured AST, 1072 finding(s)
Self re-exports: 201 statement(s) in 201 file(s) — namespace convention, non-blocking coverage

| language | findings |
| any | 1096 | css | 520 | markdown | 345 | typescript | 68 | json | 11 | sql | 10 | yaml | 1 |

| rule | findings | confirmed |
| graph/dead-exports | 687 | 0 |
| asset/markdown-stale-reference | 323 | 0 |
| asset/css-magic-spacing | 303 | 0 |
| graph/self-reexport | 202 | 0 |
| graph/unreachable-symbols | 166 | 0 |
| language/typescript/ts-hardcoded-secret | 58 | 58 |
| asset/css-hardcoded-color | 55 | 0 |
| graph/import-cycles | 14 | 14 |
| language/typescript/ts-unsafe-html-sink | 7 | 7 |
| nocowboy/native-gate-failed | 6 | 6 |
| graph/layer-violations | 3 | 3 |
| language/typescript/ts-suppress-type-checking | 2 | 2 |
| language/typescript/ts-dynamic-eval | 1 | 1 |
```

The post-rebase tree differs from that HEAD by two documentation/test commits
(`e4c1a393c4`, `7b8b16a1e6`); the re-runs on it were interrupted by the operator
at ~15 minutes, after the source scan and the native-gate phase but before the
file was written, so the figures above are the last completed measurement of the
same command, not a reconstructed one. Everything this pass measured after the
rebase — budget, graph ratchet, tests, typecheck — is listed below under AC3 and
"Verification commands".

The artifact carries every section the release needs: `## Run summary` with the
confirmed share, `## Findings by language`, `## Findings by rule` with the
`confirmed` column, `## Self re-exports (namespace convention)` (201 statements, quoted above),
`## Baseline and shrink` per detector,
`## Precision (clean corpus)` with the false-positive rate per blocking rule,
`## Confirmed findings` / `## Hypothesis findings`, and `## Reproduction`.

The proof run writes to a temp path on purpose. `docs/releases/1.24.0-audit.md`
is the historical record of what the 1.24.0 release measured; the generator has
gained sections since (code quality, security, legal, DevOps, stack packs,
native gates), so re-running it today into the published path would relabel
today's tree as the 1.24.0 measurement. The artifact is refreshed when a release
runs the command, not by an audit #2 pass.

### AC2 — the report is part of the release

- `packaging/publish.sh:69` runs
  `bun run --cwd ../.. audit:release-report --version "$VERSION"` immediately
  after the enforced budget step, so the published artifact and a local run
  cannot drift.
- `docs/releases/1.24.0-audit.md` is committed (264 lines) and its header is
  accurate for its own date and commit: generated 2026-11-07 at commit
  `84ee0b6edad3` with `--baseline-ref master`. `master` at `2026-11-07 10:10`
  resolved to `72b6a9aa8398`, whose committed baselines are exactly the report's
  "before" column — graph 1658, workflow 1807 — so the reproduction line needs no
  correction.

### AC3 — the baseline is at or below the target

`bun run audit:budget -- --release-version 1.25.0`:

```
  graph       877 /  1224 (start 1359, -10%) OK
  workflow    949 /  1285 (start 1427, -10%) OK
  boundary      4 /     4 (start 4, -0%) OK
  structure  1325 /  1325 (start 1325, -0%) OK
  assets      545 /   547 (start 547, -0%) OK
release budget: OK
```

The start values are the ones stored with the budget in
`scripts/audit-baseline-notes.json` (`budget.detectors.graph.start` = 1359,
`workflow.start` = 1427). Both detectors are below the −10% target: graph 877
(64.5% of start, target 1224), workflow 949 (66.5% of start, target 1285). The
baseline files themselves were not edited by this pass — the numbers are the
trunk's.

### AC4 — real defects were fixed, not accepted into the baseline

- `84a835180c` — 17 accidental `export` modifiers removed with no baseline entry
  (`ChildRecord`, `ResumeState`, `DEFAULT_TRUNK_LOCK_TIMEOUT_MS`, `HandoffGuard`,
  `HopSettlement`, seven `fd-probe` types/constants, and five `fd-probe` helpers
  that had no caller at all, deleted). The same commit made the graph build parse
  each file **once** instead of three times: 81.3s of 81.7s profiled was parsing;
  the same scan then measured 34.8s and 39.2s, and the repository-wide graph test
  completes in 39.7s inside the 60s CPU budget.
- `f84d54d866` — five exports the certification contract introduced
  (`MemoryToolSpec`, `HarnessClientCall`, `CertificationState`,
  `CertificationInput`, `CertificationDecision`) made module-private. 17 + 5 = 22
  dead exports removed at source.
- `11d55d5a14` — the verify-runner cwd fixed; 13 test directives now run with the
  package as cwd. This was the real cause of the five audit items that audit #2
  could not merge.

The graph ratchet confirms the current state: `bun scripts/graph-audit.ts` →
`new findings: 0`, `legacy findings (baseline): 870`, `fixed baseline entries: 0`,
`7` entries whose files are absent from a worktree, `✅ graph audit passed`. A
zero "fixed" count here is the post-prune truth: the 19 ids that no longer occur
were pruned with recorded reasons by `d56b196d8d`, so they are no longer baseline
entries that a run could count as fixed.

### Verification commands

| command | result |
|---|---|
| `cd packages/opencode && bun test test/nocowboy/audit/release-report.test.ts` | 13 pass, 0 fail (62 expect) |
| `cd packages/opencode && bun test test/nocowboy/audit/graph/graph.test.ts` | 26 pass, 0 fail (121 expect, 29.05s) |
| `cd packages/opencode && bun test test/nocowboy/audit/languages/matcher.test.ts` | 7 pass, 0 fail (14 expect) |
| `bun run --cwd packages/opencode typecheck` | exit 0 (`tsgo --noEmit`) |
| `bun run typecheck` (root `bun turbo typecheck`) | 14/14 tasks successful, exit 0 |
| `bun run audit:budget -- --release-version 1.25.0` | `release budget: OK` |

All seven `files:` directives of the item exist:
`packages/opencode/src/nocowboy/audit/release-report.ts`,
`scripts/audit-release-report.ts`, `docs/releases/1.24.0-audit.md`,
`docs/features/audit-self-application-report.md`, `scripts/audit-baseline.json`,
`scripts/audit-workflow-baseline.json`, `scripts/audit-baseline-notes.json`.

### Precondition for the typecheck gate in a fresh worktree

`@nocowboy/nutausik` exports `./mcp` as `./dist/mcp/index.js`, and `dist/` is
gitignored, so a freshly created worktree has no `dist` and
`nocowboy-tui#typecheck` fails on `Cannot find module '@nocowboy/nutausik/mcp'`.
Building the dependency once (`bun run --cwd packages/nutausik build`) fixes it;
both typecheck commands above were run after that build. This is a build-order
precondition of the repository, not a defect of the report: the release path
builds the packages before it runs the report, and the gate table inside the
report records each gate's own exit code.

### What the full run reports on this linked worktree

The report is honest about its own tree. The proof run's `## NoCowboy profile`
section records native-gate failures, each with the command's own output as
evidence:

- `test:packages/nocowboy-engine-adapter`, `test:packages/nocowboy-runtime` —
  stub packages whose `test` script is a bare `bun test` with no test files
  (`0 test files matching …`), so the gate exits 1;
- `perf-check` — `compiled target not found (… packages/opencode/dist/*/bin/nocowboy)`:
  the performance gate needs the compiled binary, which a source worktree does
  not have;
- `test:packages/core` — 9 stale fork-era expectations that still assert the Kilo
  branding (`X-Title: Kilo Code` and the Kilo referer header) while the code
  sends the NoCowboy values;
- `test:packages/opencode` — `nocowboy/components/nutausik.test.ts` requires a
  local `.nutausik/config.json`, which is gitignored;
- `verify-roadmap --all` — 3 of 923 checks fail in a linked worktree, whose
  tree does not check out every source the roadmap references.

These belong to their own items; they are recorded here because the report
surfacing them is exactly the point of the self-application audit.
