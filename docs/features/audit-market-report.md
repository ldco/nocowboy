# Publishable project audit report

**Roadmap item:** `audit-market-report` (release `v1.27.0`)

## What it does

`nocowboy audit project-report` turns one run of the audit engine into a
publishable artifact: `docs/audit/<date>-project-audit.md` plus JSON and SARIF
sidecars. The report opens with what a human needs before any table — an
executive summary and a risk score — and then makes every claim traceable to the
run that produced it:

- **Executive summary** — verdict, risk band and score, confirmed/hypothesis
  counts with the severity split, files in scope, checked and unchecked domains,
  RISE profile and StackPack coverage, named holes, evidence gaps, the cost of
  the run and the trend against the previous artifact.
- **Risk score** — `0..100`, higher is worse, derived only from the run: each
  driver is printed with its count and its points, and the method is stated
  verbatim in the report.
- **Coverage map** — every required domain (`ui-ux`, `design`, `security`,
  `legal`, `api`, `db`, `devops`, `deps`, `perf`, `code-quality`) with status,
  files, findings, confirmed count, named holes and a citation of the section
  that carries the detail; every RISE artifact profile (`web`, `cli`, `mcp`,
  `library`, `puppetmaster`, `desktop`, `mobile`, `data`, `embedded`); every
  detected StackPack with its package root, so a monorepo's repeated pack ids
  stay distinguishable.
- **Previous-run comparison** — total, confirmed and hypothesis findings,
  unchecked zones, unchecked domains and the risk score, each with a delta;
  domain status changes are named.
- **RISE per profile** — what each artifact profile declares, what actually ran,
  and which profile-scoped rules fired.
- **MCP hygiene** — audited config surfaces, declared servers with transport and
  status, declaration findings, and the RISE MCP profile's tool-level checks.
- **Findings with evidence, repro and trend** — every listed finding carries its
  evidence lines, its repro command, its cost attribution (deterministic scan =
  "0 model calls"; a semantic finding is attributed to the run's spend, never a
  per-call guess) and its trend (`new` or `known` against the accepted baseline).

The engineering sections follow unchanged: `Run summary`, `Findings by
language`, `Findings by rule`, `Findings by domain`, `Code quality`, `DevOps`,
`Performance`, `Security`, `Legal (152-FZ)`, `Design & Styles`, `UI/UX and
accessibility`, `API`, `Database`, `Baseline and shrink`, `Precision`,
`Adversarial verification`, `Cost and latency`, `Reproduction`.

## Where it lives

| Path | Responsibility |
|------|----------------|
| `packages/opencode/src/nocowboy/audit/market-report.ts` | coverage ledger, risk score, previous-run comparison, market sections |
| `packages/opencode/src/nocowboy/audit/artifacts.ts` | "a report is never audit input" detection used by every walker, and the path predicate that makes a self-written artifact a satisfied reference |
| `packages/opencode/src/nocowboy/audit/release-report.ts` | assembles the run (domain adapters, profiles, MCP, deps, API, DB) and renders the document |
| `packages/opencode/src/nocowboy/audit/full-report.ts` | `runFullAuditReport`, `writeFullAuditReport` — variant, date, sidecars |
| `packages/opencode/src/cli/cmd/audit.ts` | `audit project-report` subcommand |
| `packages/opencode/src/nocowboy/audit/contract/api.ts` | `## API` section the coverage map cites |
| `packages/opencode/src/nocowboy/audit/rules/database.ts` | `## Database` section the coverage map cites |
| `packages/opencode/test/nocowboy/audit/market-report.test.ts` | pins the acceptance criteria and the honesty invariants |
| `docs/audit/<date>-project-audit.md` and its sidecars | the artifact |

## Risk score

```
points = confirmed findings (critical 10, error 6, warning 3, info 1)
       + hypothesis findings (critical 3, error 2, warning 1, info 0)
       + 4 per unchecked domain
       + 1 per named unchecked zone (uncovered subsystem or requirement)
       + 1 per confirmed finding without an independent verdict
score  = round(100 × points ÷ (points + 50))
```

Bands: low < 20, moderate < 40, elevated < 60, high < 80, critical >= 80. The
map is monotone and asymptotic, so the score never saturates at 100 and a run
that covered every domain with no finding scores 0. A gap in coverage costs
points: that is the only way the score stays honest about what was not run.

## Honest `unchecked`

- A domain that did not run is `unchecked`, **must** name its reason, and
  carries no findings — `buildDomainLedger` throws on a missing reason, a
  duplicated domain, and a domain that claims findings without a section.
- A domain, profile or StackPack that did not run is never described as
  "clean"; an empty profile table says it is empty, not clean.
- A missing previous run is `unchecked`, never "improved". A same-date artifact
  is deliberately not compared against itself, so an identical re-run stays
  byte-identical.
- An unreadable previous sidecar is named with its error and the trend stays
  `unchecked`.
- A scan-only run says so in the header (`project-audit — scan only (no agent
  pass)`) and in the agent section; it never claims agent coverage.
- The run summary prints the coverage map's unchecked-domain count, so the two
  numbers in the document cannot disagree.

## Determinism

The artifact is a pure function of the tree and the `--date` (plus the baseline
reference when one is passed):

- no clock (the date comes from `--date` or, by default, the last commit date),
  no locale-dependent formatting, no wall-clock latency in the document (the
  section says where timings live instead);
- **no HEAD is recorded**: the report carries `Version`, `Generated`, `Layer`,
  `Mode`, `Report`, `Reference baseline` and `Reproduce`, but no commit id, so
  the bytes cannot change merely because the artifact itself was committed.
  Provenance comes from git history: the artifact is committed alongside the
  tree it describes;
- every walker sorts its input; path lists and rule lists are sorted before they
  reach the document, and every sort whose order reaches the artifact compares
  code points (`compareCodepoints`), not `localeCompare`, which depends on the
  host's default locale;
- report artifacts are **never audit input**: `isAuditArtifact` recognises the
  markdown, JSON and SARIF this engine writes (by content, not by path, because
  `--output` accepts any path) and every repository walker skips them — a second
  run cannot count the first run's artifact as a source file, an API config or
  a documentation asset;
- a path this engine itself writes is **never a stale reference**: a doc may
  cite `docs/audit/<date>-project-audit.md`, and the reference is satisfied by
  the artifact the run produces even before that artifact is git-tracked, so the
  finding count cannot move with the artifact's trackedness;
- the previous run is read strictly earlier than `--date`, so the same-day
  artifact is not its own baseline.

Same tree + same `--date` + same baseline gives the same bytes in the markdown,
the JSON and the SARIF sidecar, whether the artifact is present but untracked
(the generating state) or committed. A test asserts the byte identity for all
three files; the release procedure re-generates and compares the three hashes.

## CLI surface

```
nocowboy audit project-report [--root <dir>] [--date YYYY-MM-DD] [--output <path>]
                              [--audit] [--baseline-ref <rev>]
                              [--attestations <file>] [--legal-attestations <file>]
                              [--ui-attestations <file>] [--puppetmaster]
                              [--no-native-gates]
```

- **Scan-first by default.** The default run is deterministic and reproducible;
  the agent pass is opt-in with `--audit`. The report labels a scan-only run.
- `--date` fixes the generation date; without it the last commit date is used.
- `--output` overrides the artifact path; the JSON and SARIF sidecars follow it.
- `--no-native-gates` records the repository's own native gates as unchecked
  instead of running them (the deterministic default for the committed example).
- `--baseline-ref`, `--attestations`, `--legal-attestations`, `--ui-attestations`
  and `--puppetmaster` feed the baseline-shrink, adversarial, legal, UI/UX and
  PM4 sections.

Exit codes: `0` artifact written, `1` the report could not be generated (the
message names the section), `2` cancelled — no artifact is written.

## Artifacts

| File | Contents |
|------|----------|
| `docs/audit/<date>-project-audit.md` | the publishable document |
| `docs/audit/<date>-project-audit.json` | the report object: `market` (risk, domains, profiles, stacks, MCP, counts, trend, previous), findings, detectors, domain reports, cost |
| `docs/audit/<date>-project-audit.sarif.json` | SARIF 2.1.0 for code scanning, one result per reported finding |

The committed `docs/audit/2026-11-11-project-audit.md` is the example artifact
for this release, following the `2026-11-08` and `2026-11-09` precedent.

## Repo state repaired

This item landed on a tree whose graph ratchet was red: 58 findings above the
877-entry baseline. The split was 18 from the new module and 40 from files
merged by earlier items that never recorded their baseline entries.

- **18 unused exports removed from `market-report.ts`.** Only the symbols a real
  consumer imports stay exported (`MARKET_DOMAINS`, `MARKET_DOMAIN_TITLES`,
  `buildDomainLedger`, `buildMarketSummary`, `buildRiskScore`, `readPreviousRun`,
  `renderCoverageMap`, `renderExecutiveSummary`, `renderFindingsDetail`,
  `renderMcpHygiene`, `renderPreviousRun`, `renderProfiles`, `renderRiskScore`,
  `riskScoreFromPoints`, `MarketBuildInput`, `MarketDomainInput`,
  `MarketMcpReport`, `MarketPreviousRun`, plus those `release-report.ts` imports).
  Internal-only types and constants lost their `export`: `MarketDomainRow`,
  `RiskBand`, `RiskComponent`, `MarketRiskScore`, `CONFIRMED_WEIGHT`,
  `HYPOTHESIS_WEIGHT`, `UNCHECKED_DOMAIN_POINTS`, `UNCHECKED_ZONE_POINTS`,
  `UNVERIFIED_CONFIRMED_POINTS`, `RISK_METHOD`, `RiskInput`, `MarketStackRow`,
  `MarketProfileRow`, `MarketPreviousComparison`, `MarketComparisonInput`,
  `MarketCounts`, `MarketRenderInput`, `FindingsDetailOptions`.
- **40 legacy entries accepted into the baseline with provenance.** They come
  from `audit/orchestrator.ts` (15), `audit/batch-review/*` (13),
  `audit/quality-gate/*` (2), `audit/stacks/profiles/nocowboy.ts` (1),
  `harness/launcher.ts` (5), `session/prune-plan.ts` (2),
  `session/goal-liveness.ts` (1) and `memory-guard.ts` (1), under
  `graph/dead-exports` and `graph/unreachable-symbols`. Reason: those items were
  merged before the baseline recorded their entries; the graph rules themselves
  did not change since the baseline was pruned (`1ee355276c`, 2026-11-09), so
  this is legacy dead surface, not a detector regression. Both ruleIds carry
  rule-level notes (owner, reason, expiry), so every new entry resolves an
  annotation; `assertAnnotatedBaseline` passes over all 917 entries.

Baseline: **877 -> 917 entries** (union update, nothing pruned). Evidence:
`bun scripts/graph-audit.ts` (verify mode) exits 0 with `new findings: 0`.

After the rebase, two more `graph/dead-exports` findings appeared from the
trunk's own `budget.ts`: `ContainerLimitOptions` and `MemoryLimitInput` were
exported by `fb18213af0` but imported nowhere. They are parameter types of
exported functions, so the keyword was dropped in the trunk (`88dc254312`)
instead of baselining dead API; the baseline needs no entry for them.

## Verification

| Command | Result |
|---------|--------|
| `cd packages/opencode && bun run typecheck` | `tsgo --noEmit`, clean |
| `cd packages/opencode && bun run test test/nocowboy/audit/` | 91 files, 91 passed |
| `bun scripts/graph-audit.ts` | exit 0, `new findings: 0` |
| `bun packages/opencode/src/index.ts audit project-report --date 2026-11-11 --no-native-gates` | exit 0; the md/json/sarif bytes are identical whether the artifact is present-but-untracked (the generating state) or committed, and identical across a second run |
