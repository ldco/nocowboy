# Codex-level audit layer

> Roadmap id: `audit-codex-level` — status is tracked in `docs/roadmap.json`.
> Release: v1.27.0.

## Description

The 1.26.0 modules gave the audit a real context engine, a live semantic agent,
an adversarial verifier and a measured corpus. This item adds the missing layer
on top of them: a **project profile**, a **domain × stack routing matrix**, a
**requirements context**, and the wiring that makes an audit an agent pass by
default instead of a deterministic scan with an optional model attached.

The invariant is the point:

- `scan` and `verify` are 0 LLM and are never called an audit;
- `audit` runs agents over real code against real requirements;
- an agent run that could not examine a zone reports `unchecked`, never `clean`;
- an incomplete run exits **2**, not 0;
- a finding without `file:line`, `evidence`, `repro` and (where requirements
  apply) `requirementId` is dropped by the validator.

## Layer separation

| Layer | LLM | Command / entry point | Artifact |
| --- | ---: | --- | --- |
| Testing / verification | 0 | `nocowboy roadmap verify`, `bun run test`, `typecheck`, `lint` | gate exit code |
| Static scan | 0 | `nocowboy audit scan [--diff]` | none (or an audit consumes it) |
| Merge scan gate | 0 | `scripts/audit-ci.ts`, `runMergeGate` (`scan merge gate`) | `docs/audit/<date>-merge-gate.md` |
| Project audit | yes | `nocowboy audit full` (default), `/audit`, TUI "Run the project audit" | `docs/audit/<date>-project-audit.md` |
| Diff audit | yes | `nocowboy audit diff [--changed …]` | none by default |
| Completion audit | 0 | `roadmap_audit(scope="all")` / roadmap run end | `docs/audit/<date>-completion-audit.md` |
| Review | yes | `reviewer` agent, `batch-review` (separate item) | review-quality log |

`--no-audit` exists only as a debugging escape hatch and the resulting artifact
says "scan findings only; do not read it as a code audit".

**Residual naming conflict (honest):** the CLI still exposes
`nocowboy audit verify` as the *adversarial LLM verifier* from 1.26.0. The
0-LLM `verify` layer is `nocowboy roadmap verify` / tests. Renaming that
subcommand is owned by the separate `audit-terminology` item; this item labels
the command and the artifact explicitly instead of silently overloading the
word.

## Flow

```
paths ──► ProjectProfile (modules, stacks, frameworks, languages, infra, domains)
             │
             ├──► routing matrix (path → applicable domain × stack cells)
             │         │
             │         └──► one agent input per cell:
             │                domain prompt + StackPack recipes + requirements
             │                + bounded context bundle + deterministic findings
             │
             ├──► RequirementsContext (AGENTS / PRINCIPLES / ADR / roadmap AC+verify / profile)
             │         └──► requirement → subsystem + files mapping
             │
             └──► semantic pipeline
                       ├── cache (hash of zone + context + requirements + model)
                       ├── validator (evidence + requirementId)
                       └── coverage ledger (checked / unchecked cells)
                                │
                                └──► project / completion artifact + JSON/SARIF
```

## Modules added or wired

| Path | Responsibility |
| --- | --- |
| `src/nocowboy/audit/routing/profile.ts` | `ProjectProfile`: modules from manifests, stacks/frameworks from the StackPack detector, languages from extensions, infra from canonical files. Evidence-based; no assumptions. |
| `src/nocowboy/audit/routing/domains.ts` | Domain registry: security, api-db, devops, ui-ux, design, a11y, perf, deps, code-quality, legal, docs-config, RISE, MCP. Each has narrow path rules and a judgement focus. |
| `src/nocowboy/audit/routing/matrix.ts` | `routeAudit(profile, paths)` → only applicable `domain × stack` cells; a cell groups many files, there is no agent per file. |
| `src/nocowboy/audit/requirements/*` | Extraction, stable ids, mapping, scope filtering, hashing and prompt rendering. |
| `src/nocowboy/audit/semantic/cache.ts` | File/memory cache keyed by zone, context hash, requirement ids **and text**, stack prompts, domain and model. Write-through, so an interrupted run resumes. |
| `src/nocowboy/audit/semantic/settings.ts` | One project-config seam shared by the CLI, the TUI button and the completion path. |
| `src/nocowboy/audit/quality-gate.ts` | Corpus metrics → precision/recall/FPSR per domain and StackPack → release verdict + trend ratchet. |
| `src/nocowboy/audit/workflow.ts` | Builds profile → requirements → cells; partitions into agent cells; records budget/dropped cells; computes `incomplete`. |
| `src/nocowboy/audit/release-report.ts` | Renders agent findings, requirement coverage, routing matrix, unchecked zones, review aggregates, budget and model identity; writes sidecars. |
| `src/nocowboy/audit/full-report.ts` | Defaults to the agent audit; `completion: true` writes the scan-only artifact; atomic write and cancel semantics. |
| `src/cli/cmd/audit.ts` | `full`/`diff` default to agents, `scan` is the 0-LLM command, `--no-audit`, `quality-gate`, shared agent resolution. |
| `src/nocowboy/roadmap/audit.ts` | Completion audit passes `audit:false, completion:true` and aggregates the recorded review verdicts. |

## ProjectProfile and routing matrix

`buildProjectProfile` answers only "what exists here":

- **modules** — package roots with a manifest, named from `package.json` when it
  parses, otherwise the directory;
- **stacks/frameworks** — the existing StackPack detector result;
- **languages** — from the file extensions the audit already indexes;
- **infra** — Docker, CI, Ansible, Terraform, Kubernetes, Traefik, Nginx,
  Caddy, `.env`, by canonical file name;
- **domains** — the union of domains whose path rules match.

`routeAudit(profile, paths)` then emits one cell per
`(domain, stack, module, language)` that has at least one matching file. A UI
file never receives the `api-db` prompt; a migration never receives `a11y`.
`code-quality` is the only domain that applies to every source file.

`audit diff` passes the incremental zone (changed files + one-hop graph
neighbours) to the same function, so only affected cells run. The full matrix
runs on `audit full` / release, not per feature.

## Requirements context

Sources, in this order:

1. `AGENTS.md` — imperative bullets under a heading (code fences ignored);
2. `docs/PRINCIPLES.md` — `### Pn. … — ENFORCED|ADVISORY` blocks, with the gate
   line as the requirement text;
3. `docs/adr/*.md` — the `## Decision` paragraph;
4. `docs/roadmap.json` — AC checkboxes and `verify` directives of **done/merged**
   features only (a planned AC is not a current promise);
5. the ProjectProfile — one requirement per detected stack and per uncovered
   module.

Ids are stable: `req.<source>.<anchor>.<n>`, derived from the source and heading
or feature, never from a line number. The context hash covers ids, text and
mapping; changing a requirement invalidates the semantic cache.

Mapping is textual and deterministic. Backticked paths, path-like words, module
names and requirement references are resolved against the audit scope:

- a path that exists and is code → `mapped`;
- a path that exists only as docs/config → `scan` (deterministic rules cover
  it, no agent claims it);
- a path the repository does not contain → `unchecked`, named in the report, and
  the run is incomplete.

## Agent contract

Each cell produces a prompt with these sections:

- language pack and StackPack focus;
- domain focus (specialist judgement, not linter rules);
- requirements mapped to the cell;
- bounded source context: snippets, call chains, tests, types, docs, config,
  with redaction and a byte budget;
- deterministic findings already in the zone, which the agent must not repeat.

The validator drops a claim missing `claim`, `file`, `line`, `evidence`,
`repro` or `confidence`, and — when the cell lists requirements — missing
`requirementId` or citing one not mapped to the cell. Accepted claims are
`confidence: "hypothesis"` until the adversarial verifier decides. Duplicate
claims from different domains share a stable id and are merged with unioned
evidence.

The verifier report is classified into **confirmed**, **hypothesis** and
**unchecked** (`classifyVerification`), and the artifact prints all three counts.

## Coverage and incomplete runs

The semantic ledger names every cell:

- `checked` — the agent ran and returned a validated answer (clean or findings);
- `unchecked` — no language pack, a language mismatch, an agent/transport
  failure, malformed output, no mapped requirement, or a cell dropped by the
  cell budget.

A dropped cell carries the reason `cell budget exhausted; raise
audit.semantic.max_cells or narrow the scope`. Unmapped requirements are listed
in `## Requirement coverage` with the reason their anchor is missing.

`incomplete = semanticUnchecked || uncheckedRequirements || droppedCells ||
uncoveredChanged`. `evaluateRatchet` turns that into exit **2**; a clean run is
0, blocker findings are 1.

## Budget, cache, resume, cancel

- `audit.semantic.max_cost_usd`, `max_tokens`, `timeout_ms`, `retries`,
  `max_symbols`, `max_edges` and the new `max_cells` bound the run.
- The cache key includes the zone files, context hash, requirement ids and text,
  stack prompts, domain and model. A hit spends no tokens and is reported as a
  cache hit.
- The cache is write-through: a killed run keeps every completed cell and the
  next run resumes.
- The report is rendered in memory and renamed into place only at the end; a
  cancel before the rename removes the temp file and leaves the previous report
  untouched.

## Artifacts

Project audit (`audit full`, `/audit`, the TUI button):

- `docs/audit/<date>-project-audit.md`
- `docs/audit/<date>-project-audit.json`
- `docs/audit/<date>-project-audit.sarif.json`

The markdown contains: run summary, agent audit (model, calls, tokens, cost,
cache hits, checked/unchecked cells, findings per domain), findings by
language/rule/domain, code-quality/devops/legal/security sections when enabled,
confirmed/hypothesis findings, unchecked zones, requirement coverage with the
requirement → subsystem/files table, routing matrix with each cell's status,
baseline/shrink, precision, adversarial verification with the
confirmed/hypothesis/unchecked classification, cost/budget and reproduction.

Completion audit (`roadmap_audit(scope="all")` or the end of a roadmap run):

- `docs/audit/<date>-completion-audit.md` (+ JSON/SARIF)

It is 0 LLM: the roadmap verifier, the deterministic scan, and the reviewer
verdicts already recorded for the run. Its `## Review verdicts` section is an
aggregation, not a new review, and the `## Agent audit` section states that no
code audit was performed.

## Quality gate

`nocowboy audit quality-gate [--json] [--no-gate]` and the release preflight
(`scripts/audit-release-verify.ts`) run the deterministic semantic corpus,
derive per-domain and per-StackPack precision/recall/FPSR, and fail below the
floors in `.nocowboy/audit-quality.json` (defaults: precision 0.5, recall 0.8,
FPSR 0.5). The defaults are measured floors, not an aspiration; the persisted
trend is the regression ratchet, so a run may pass the floors and still fail if
a metric dropped. Raising the bar is an explicit, reviewable config change.

## AC → evidence

| AC | Status | Evidence |
| --- | --- | --- |
| 1. `audit full` agent by default; scan/verify 0 LLM and separated | met, with the documented `audit verify` naming conflict | `test/nocowboy/audit/codex-level.test.ts` → "audit full runs the agent by default; audit scan and --no-audit are 0 LLM"; `bun run --conditions=browser src/index.ts audit --help` lists `scan` and the agent defaults |
| 2. Profile detects stacks/frameworks/modules/infra; matrix only applicable cells | met | `test/.../routing/routing.test.ts`; codex-level "profile, routing, requirements…" asserts express, infra, and no `ui-ux`/`a11y` on a server file |
| 3. Agent = domain + stack + requirements + context; no agent-per-file, no all-domains | met | codex-level asserts prompt sections, cell grouping and `requests.length > 1` with many files per cell; routing test "one cell groups many files" |
| 4. `audit diff` only affected cells; full matrix on project-audit | met | codex-level "audit diff runs only the changed subsystems…" compares full vs diff cells and excludes Java/Dockerfile |
| 5. Coverage names checked/unchecked; duplicates deduped | met | codex-level asserts one semantic finding after several cells and an unchecked Java cell; `semantic/agent-contract.test.ts` dedupe/cache |
| 6. Context supplies code, calls, tests, types, docs, config; budget/redaction | met (1.26.0 engine) | codex-level asserts snippets + tests + docs + config + budget; `test/nocowboy/audit/context/*` bounds/redaction suites |
| 7. Requirements with stable ids and requirement → subsystem/files | met | `requirements.test.ts` (ids across line shifts, mapping, hash); codex-level asserts `req.agents.security.1 → src/server.ts → fixture-app` |
| 8. Findings without requirementId/file:line/evidence/repro dropped; verifier distinguishes confirmed/hypothesis/unchecked | met | `agent-contract.test.ts` (missing/foreign requirementId rejected); `codex-level.test.ts` classification unit test; `classifyVerification` in `verify/verifier.ts` |
| 9. Unchecked requirements/subsystems named; incomplete exits 2 | met | codex-level asserts `incomplete`, `exitCode === 2`, java unchecked zone and "Unchecked requirements" in the artifact |
| 10. Budget, resume, unchanged zones free, cancel writes nothing | met | codex-level budget/cache/cancel tests; `semantic/cache.test` via agent-contract; `writeAtomic` cancellation test |
| 11. `audit diff` changed only; full agent audit on project-audit/release | met | codex-level diff test; `audit full` default test |
| 12. Completion audit: no new LLM pass; aggregates review verdicts + verify/scan | met for the no-LLM and aggregation halves; `batch-review` producer is a separate item | codex-level "completion artifact is scan-only…" asserts no agent, artifact label and `## Review verdicts`; `roadmap/audit.ts` passes `audit:false, completion:true, review` |
| 13. Quality gate per domain/StackPack; precision/recall/FPSR; release blocked | met | `quality-gate.test.ts` (real corpus, per-scope metrics, strict targets block, CLI target file, trend recording); `scripts/audit-release-verify.ts` calls it before the release verify |
| 14. Project artifact with scan + agent + requirements + unchecked + budget + model; JSON/SARIF | met | codex-level artifact test asserts every section and sidecar; `audit-full-report.test.ts` validates SARIF |
| 15. No 0-LLM run called an audit; button starts the agent audit | met | UI title/command changed to "Run the project audit"; merge gate renamed "scan merge gate"; `audit.txt` says a scan alone is `audit scan`; codex-level default-agent test |
| 16. Tests: fake agent, validator, coverage, budget, requirements, context bounds; e2e PM4/NoCowboy | met for the layer; live-model PM4/NoCowboy e2e remains environment-bound | `codex-level.test.ts` (fake agent e2e), `requirements.test.ts`, `routing.test.ts`, `context/*`, `nocowboy-profile.test.ts`, `puppetmaster-profile.test.ts` |
| 17. `bun run typecheck`, profile tests green | met | `bun run typecheck`; profile tests: 58 pass |

## Known limits / what remains

- **`batch-review` producer.** Combined-diff LLM review is its own roadmap item.
  This item delivers the consumer side: completion is 0 LLM and prints the
  recorded review-quality aggregate. Until `batch-review` records combined-diff
  verdicts, that section aggregates the per-item reviewer verdicts only.
- **`audit verify` naming.** See the residual conflict above; the rename belongs
  to `audit-terminology`.
- **Live-model PM4 / NoCowboy e2e.** CI proves profile/detection and the full
  pipeline with a fake agent; a live run on both real repositories requires a
  provider credential and is not part of the deterministic suite.
- **Quality floors.** The default floors are intentionally low enough to accept
  the current measured corpus; per-domain precision is below the aspirational
  bar (devops/express/kubernetes). Raising them is a deliberate config change,
  and the persisted trend already blocks regressions.
- **Docs/config agent coverage.** Docs and config paths are requirements anchors
  and scan territory; an agent cell is created only for code paths. A
  requirement that exists only in docs is `scan`, not `mapped`.
