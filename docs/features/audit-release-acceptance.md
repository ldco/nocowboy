# Audit release acceptance

**Roadmap item:** `audit-release-acceptance` (release `v1.27.0`)

## What it does

Turns "the 1.27.0 audit works" into a checklist the tree has to satisfy.
`packages/opencode/src/nocowboy/audit/acceptance/index.ts` derives one verdict
per release acceptance criterion from the repository itself — domains and their
corpora, the StackPack catalogue, the project profiles, the evidence invariant,
the report pair, the release-facing docs and the 1.26.0 substrate modules.

Run it with:

```bash
nocowboy audit acceptance                 # human checklist
nocowboy audit acceptance --json          # machine-readable
nocowboy audit acceptance --release 1.27.0
```

Exit codes: `0` accepted (every check `pass`), `1` rejected (at least one
`fail`), `2` incomplete (`unchecked` evidence remains). `incomplete` is never
rendered as accepted and never folded into a pass.

## Honesty rules

- `pass` needs evidence produced by the tree, never by this page.
- `fail` means the release claim is false for the tree it was checked on.
- `unchecked` means the claim could not be measured here, and it carries the
  reason. A native gate that did not run is `unchecked`; an artifact that was
  never written is `unchecked`.
- `manual` exists for a criterion no code can decide. The checks below never use
  it; the AC table at the end names the one criterion that stays manual.
- Nothing is restated: domains, StackPacks, report paths and titles, the
  evidence invariant and the quality gate are imported from the modules that
  ship them, so changing the code changes the verdict. A second hardcoded copy
  of a catalogue would be a lie the next merge could not correct.

## The checklist as measured on this tree

`bun packages/opencode/src/index.ts audit acceptance` → **incomplete (18 pass, 0 fail, 2 unchecked, 0 manual)**:

| Check | Verdict | Evidence |
|---|---|---|
| `domains/corpus` | pass | 14/14 required domain rows have a corpus |
| `domains/market` | pass | 10 market domains, each with corpus cases (security 15, legal 9, code-quality 15) |
| `domains/infra` | pass | nginx, traefik, kubernetes, terraform each with clean + defect cases |
| `stacks/matrix` | pass | 47 implemented packs, 16 declared but reported unchecked |
| `stacks/languages` | pass | detection per language/framework (TS, Python, Go, Rust, JVM, PHP, Ruby, .NET, Elixir, mobile, Rust GUI) |
| `stacks/unsupported` | pass | 6 declared-but-unimplemented frameworks detected as unsupported, never clean |
| `mobile/matrix` | pass | Capacitor, Flutter, React Native detected; `profile:mobile` has 21 corpus cases |
| `profiles/project` | pass | PuppetMaster implemented (3 checks), NoCowboy detected (6 checked artifacts) |
| `profiles/harness` | pass | NoCowboy CLI/TUI, MCP, library and web-UI profiles each covered by corpus cases |
| `native/gates` | **unchecked** | 13 native gates are declared by corpus cases; 0 were executed here — they run on the release path, not in the corpus |
| `reports/pair` | pass | project and completion reports render distinct titles at distinct paths |
| `reports/artifacts` | **unchecked** | the 2026-11-11 project artifact is committed; no `<date>-completion-audit.md` artifact exists in this tree — a completion-audit run writes it |
| `merge-gate/no-artifact` | pass | `merge-gate.ts` writes no report |
| `evidence/invariant` | pass | 230 confirmed findings in the committed project artifact all carry evidence |
| `quality/attached` | pass | precision 0.925, recall 1.0, FPSR 0.075, DER 0, ADR 1 — both live and attached |
| `claims/superiority` | pass | 5 release-facing documents scanned for superlatives |
| `claims/codex-level` | pass | no comparative label in the release-facing documents (see the finding below) |
| `docs/facts` | pass | README, README.ru, 24 WHY anchors resolve, benchmark page + raw JSON |
| `release/notes` | pass | `docs/releases/1.27.0.md` exists |
| `substrate/modules` | pass | context engine, live semantic agent, live verifier, semantic corpus all in the tree |

### Finding fixed during acceptance

The release notes called `audit/context` + `requirements/` + `routing/` a
"Codex-level layer" while every model-backed benchmark cell is recorded as
`not measured`. Per the release's own rule ("a superlative needs attached
metrics"), the section is now titled **Requirement-mapping layer** — it
describes the code, it does not claim parity.

## Limits (honest)

- **Native gates stay `unchecked`.** They are executed by the release path
  (`packaging/publish.sh`), not by the corpus; a corpus case can only declare
  that a gate *would* run. Acceptance cannot turn "declared" into "ran".
- **The completion artifact stays `unchecked`** until a completion-audit run
  writes `docs/audit/<date>-completion-audit.md`. The pair check proves the two
  surfaces render differently; it does not fabricate the missing file.
- **The inventory of the docs tree is not re-proved per line.** `docs/facts`
  checks presence, anchors and the gate, not the truth of every sentence.
- **Two reference projects** (a TS app and a Python/Go service) are not shipped
  in this repository; the corpus cases stand in for them, and a real run against
  them is a release-time action, recorded here as `unchecked` rather than
  claimed.
- **"Best on the market"** is never asserted: the AC allows it only with
  attached FPSR/DER/ADR against competitors, which this tree does not measure.
  The release says "complete by coverage, measured by quality".

## Acceptance criteria

The verdicts below are the ones this run produced. A row is `pass` only where a
check above decided it from the tree; the release-path facts this checker cannot
probe are `unchecked`/`manual` with the reason, never `pass`.

| AC | Verdict | Evidence |
|---|---|---|
| All domains implemented, none silently unchecked | pass | `domains/corpus`, `domains/market`, `domains/infra` |
| PM4 profile + RISE applied | **unchecked** | `profiles/project` proves the profile exists; the native gates it declares were not executed here (`native/gates` unchecked), and RISE-on-every-project is a release-path action, not a tree property |
| No dead MCP servers | **unchecked** | hygiene is checked by `bun run audit:mcp-hygiene` on the release path; this checker has no MCP-hygiene probe, so it does not claim a pass |
| NoCowboy self-audit profile in the report | pass | `profiles/harness` + the committed project artifact |
| Mobile matrix | pass | `mobile/matrix` |
| Docs (README logo, WHY anchors, benchmark, `docs:check`) | pass | `docs/facts`, `release/notes` |
| StackPack matrix | pass | `stacks/matrix`, `stacks/languages`, `stacks/unsupported` |
| project-audit button + completion-audit 0-LLM autostart; separate reports | pass | `reports/pair`, `merge-gate/no-artifact` |
| Two reference projects + self-audit run, reports attached | **unchecked** | self-audit artifact present; the two reference projects are release-time, not in this tree |
| Quality metrics attached; "best" only when proven | pass | `quality/attached`, `claims/superiority` |
| Release notes list limits and unchecked zones | pass | `release/notes` |
| README/WHY/benchmark have no unverified promises, every table dated | pass | `docs/facts`, `claims/codex-level` |
| `docs-final-rewrite` strictly last | **manual** | a process property, not a tree property; the roadmap order is the evidence |
| 1.26.0 audit substrate in trunk | pass | `substrate/modules` |
| `DOC-01`/`H-DOC-01` canonical docs in trunk | **unchecked** | the checker proves the docs it names exist and their anchors resolve (`docs/facts`); it has no probe for the `DOC-01`/`H-DOC-01` roadmap items themselves, so their acceptance is recorded here, not claimed |
| Model policy + agent sandbox implemented, single config authority | **manual** | `audit/policy` and `audit/sandbox` ship in the tree and their own tests pass, but this checker imports neither and cannot decide "no hardcoded per-agent fallback"; the acceptance reviewer verifies it |
| "Codex/Claude level" proven or not claimed | pass | `claims/codex-level` (the claim was removed) |

## Tests

`packages/opencode/test/nocowboy/audit/acceptance/release-acceptance.test.ts`
pins the verdict on the real tree and proves every check can fail: each case
breaks exactly one input (a missing corpus row, an unsupported pack reported
clean, a comparative label without metrics, a merged report path) and asserts
the verdict moves to `fail` or `unchecked`. A check that cannot fail is not a
check.

## Verification

| Command | Result |
|---|---|
| `bun packages/opencode/src/index.ts audit acceptance` | incomplete: 18 pass, 0 fail, 2 unchecked (native gates, completion artifact) |
| `cd packages/opencode && bun run test test/nocowboy/audit/acceptance/release-acceptance.test.ts` | 1 file, passed |
| `cd packages/opencode && bun run test test/nocowboy/audit/` | 92+ files, all passed |
| `cd packages/opencode && bun run typecheck` | `tsgo --noEmit`, clean |
| `bun scripts/graph-audit.ts` | no new findings |
