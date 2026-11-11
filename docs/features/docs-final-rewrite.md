# Docs final rewrite (v1.27.0)

> Hand-written feature page for roadmap item `docs-final-rewrite`. It is the
> inventory and the verdicts behind the public documentation rewrite that
> shipped with 1.27.0. Generated pages (`docs/ROADMAP.md`, `docs/CHANGELOG.md`,
> feature pages built from merge proofs) were not edited by hand.

## What this item changed

| File | Change |
|---|---|
| `README.md` | Logo (`logo/logo.svg`), static badges, language switch, a 1.27.0 section, the audit command surface, corrected install targets, corrected code anchors (models snapshot, TUI app shell), links to WHY, release notes, benchmark and this page. |
| `README.ru.md` | New. The Russian counterpart with the same structure and the same corrections, cross-linked with the English README. |
| `docs/WHY_NOCOWBOY.md` | Rewritten from a benchmark-status placeholder into the canonical rationale: 13 code-anchored capability claims, 8 honest weak spots, a 16-row dated comparison table, the benchmark link, and "how to verify this page". |
| `docs/ru/WHY_NOCOWBOY.ru.md` | New. The Russian mirror of the WHY page. |
| `docs/reference/competitive-analysis.md` | Rewritten as an explicitly **SUPERSEDED** historical snapshot: duplicate competitor tables removed, every wrong claim replaced by a correction plus the anchor that corrects it, and a pointer to WHY and the benchmark. |
| `docs/что-такое-ноковбой.md` | Kept as a dated historical text with a SUPERSEDED banner, a correction block for the "11 MCP servers" harness claim, a corrected license row, and pointers to WHY. |
| `docs/README.md` | Index updated: WHY (both languages), 1.27.0 release notes, this page, audit terminology, and honest labels for the two historical docs. |
| `docs/releases/1.27.0.md` | New. What actually shipped in the release, split into the audit program, harness reliability, vocabulary and documentation, followed by the limits and unchecked zones. |
| `docs/features/docs-final-rewrite.md` | This page. |

No generated file was hand-edited. `bun run docs:check` regenerates and compares
`ROADMAP.md` and `CHANGELOG.md` from `docs/roadmap.json`; it is green on the commit
that carries this page.

## Acceptance criteria and evidence

| AC (condensed from the roadmap item) | Evidence |
|---|---|
| Done last; the docs describe the merged code, not the plan. | The release-notes page lists only `v1.27.0` features that are `done` in `docs/roadmap-finished.json`; two items still `planned` (`audit-release-acceptance`, this one) are excluded, and the 1.27.1 work is named as out of scope. Every capability claim in the WHY pages carries a `path:line` anchor checked against this tree. |
| All docs classified; stale docs rewritten or archived; no duplicates or contradictions. | The inventory table below (664 files) uses one classification rule. Two contradicted docs are superseded in place with banners; the duplicated competitor tables were removed. |
| README with logo, install/quickstart, screenshots, and a Russian version; installation verified. | Logo and badges are in both READMEs; the archive install path was verified against `install.sh` (staging, `sidecars.manifest`, `PATH`, config copy) and the version stamp in `packages/opencode/script/build.ts:456`; device capture is `unknown` (below). |
| WHY with code anchors, sources, dates, honest weak spots, a popular-harness table and a benchmark link. | `docs/WHY_NOCOWBOY.md` and its Russian mirror: 13 anchored claims, 8 weak spots, 16 dated rows, and two links to the benchmark report. |
| Generated docs are not hand-edited; `docs:check` is green. | No generated file is in the diff; the gate is green in the Verification table. |
| Release notes list what shipped, the limits and the unchecked zones; no unverified promises. | `docs/releases/1.27.0.md` sections 1–4 are the shipped work, section 5 is the explicit limit list, including the mocked benchmark and the 16 unimplemented packs. |

## Inventory: every markdown doc classified

Counted at this commit: **664** markdown files (`docs/**` plus the root
`README.md`, `README.ru.md`, `AGENTS.md`, and this page). Classification rule:

- **generated** — carries the generator marker, or is `ROADMAP.md` or `CHANGELOG.md`;
  never hand-edited, regenerated from `docs/roadmap.json` and the merge proofs.
- **feature (hand-written)** — a feature page without the generator marker; owned
  by its author, not by the generator.
- **backlog** — the human inbox (`docs/backlog/**`); agents create tickets there
  and never import or rewrite them.
- **archive** — historical material, kept for provenance.
- **adr, guide, reference, release notes, evidence, plans** — by directory.
- **canonical** — the root and `docs/` index pages that define what is true.

| Class | Files |
|---|---|
| feature (hand-written) | 219 |
| feature (generated from merge proofs) | 156 |
| backlog (human inbox) | 138 |
| release notes | 53 |
| reference | 27 |
| archive | 26 |
| adr | 14 |
| canonical (docs root) | 9 |
| evidence | 9 |
| guide | 5 |
| plans | 3 |
| canonical (root) | 3 |
| generated (ROADMAP, CHANGELOG) | 2 |

The count differs from the "537" in the roadmap note because the tree grew
between the ticket being written and this pass (the 1.27.0 audit feature pages,
the benchmark report, release notes and the new bilingual pages). The
classification is directory-and-marker based; a line-by-line semantic review of
every feature page was not performed, and hand-written historical feature pages
are not rewritten by this item.

## Verdicts

| Doc | Verdict | Why |
|---|---|---|
| `docs/reference/competitive-analysis.md` | **superseded in place** | A 2026-06-24 snapshot that contradicted the code (Rust, "not built yet", LiteLLM, 162MB, "no Windows", a wrong `sandbox.ts` path). Rewritten as a corrections table with anchors; duplicate tables removed. |
| `docs/что-такое-ноковбой.md` | **historical, corrected** | Dated genealogy (2026-07-14). Kept, but marked historical; the "11 MCP servers" harness claim and the MIT license row are corrected, and the remaining claims point at WHY. |
| `docs/features/provider-agnostic.md` | **generated, left alone** | Its stale title ("200+ models via LiteLLM") comes from an old roadmap row; the page is generated, so it is fixed by regenerating, not by hand. Recorded here as a known generated artefact. |
| `docs/features/docs-sync-with-code.md` | **historical** | Its 2026-11-02 note says "no Windows build"; the build matrix now defines Windows targets (the release build still filters them). The page is another item's feature page and was not edited here; the corrected statement lives in the README and in the corrections table. |
| `docs/analysis/*` dated snapshots | **reference, dated** | Each already declares its date and that the code wins; no rewrite needed. |
| `docs/archive/**`, `docs/codex_audit/**` | **archive** | Historical by construction. |

Nothing was moved into `docs/archive/`: the two contradicted documents keep
their paths (other pages link them) and carry an explicit SUPERSEDED banner plus
a pointer, which is equivalent and preserves inbound links.

## Corrections applied to the public docs

| Old claim | New statement |
|---|---|
| `nocowboy --version` prints `1.18.1` | Prints the build's version; no version is hardcoded in the README. |
| Models live in `packages/opencode/src/provider/models-snapshot.json` | No such JSON is committed. The snapshot is prepared at build time (`packages/opencode/script/nocowboy/models-snapshot.ts:64`), shipped as `models-snapshot.json` next to the binary (`packages/opencode/script/build.ts:352`), parsed by `packages/opencode/src/nocowboy/provider/models-snapshot.ts:1`, and refreshed through `packages/opencode/src/nocowboy/provider/models-refresh.ts:5`. |
| Linux x64 and arm64, or macOS x64 and arm64; Windows via the binary | Release binaries are Linux x64 and macOS arm64; the matrix defines more targets, the default release build filters them; Windows source runs use `NOCOWBOY_GIT_BASH_PATH`. |
| TUI code is `packages/opencode/src/cli/cmd/tui/*` | That tree holds components, renderer and keymap; the app shell and routes are `packages/opencode/src/nocowboy/cli/cmd/tui/*`. |
| Latest release notes are 1.18.1 | Release notes index points to 1.27.0 and this page. |
| "200+ providers via LiteLLM" (competitive analysis) | No LiteLLM in this tree; the catalog is the bundled `models.dev` snapshot plus AI SDK wiring. Provider count is `unknown`. |
| "Shared MCP: one set of servers for all sessions" | MCP servers run as daemons with a build identity; per-session memory savings are `unknown` (not measured). |
| "11 MCP servers, ports 9200-9219" | NUTAUSIK is the built-in project-scoped core; legacy first-party servers were removed; the port table is `unknown`. |

## Marked unknown (not asserted)

- **TUI screenshot or GIF.** No screen capture asset exists in the repository, and
  no capture was produced in this environment (the worktree has no installed
  dependencies, so the headless OpenTUI renderer could not run). The README
  embeds the real logo and badges; no fabricated image was committed.
- **Binary size.** No committed measurement.
- **Provider count.** Depends on the bundled `models.dev` snapshot; not counted.
- **Cursor, Windsurf, Traycer.** No public repository was reachable for a
  first-party claim; the comparison rows say so and point at the dated snapshot.
- **Ecosystem size.** No adoption data in the repository.
- **Per-session MCP memory savings.** Mechanically plausible, not measured.

Not a drift: the `VERSION="1.18.1"` line in the repository's `install.sh` looks
stale but is a template — the archive build rewrites it with the released
version (`packages/opencode/script/build.ts:456`). It is documented that way in
the READMEs and was not edited by this docs item.

## Verification

Commands actually run in this worktree, in this order:

| Command | Result |
|---|---|
| `bun run docs:check` | **PASS** — `version 1.26.8 (package, finished, roadmap, changelog)`, `Generated docs are in sync with docs/roadmap.json`, `known-issues.md version matches packages/opencode/package.json (1.26.8)`. |
| `ls README.md README.ru.md docs/WHY_NOCOWBOY.md docs/ru/WHY_NOCOWBOY.ru.md docs/releases/1.27.0.md docs/features/docs-final-rewrite.md` | all six present. |
| Relative-link check over the nine touched docs (Python, because the repository ships no link command) | **0 broken** links in local paths. |
| `rg -n "LazyCommand" packages/opencode/src/cli/registry.ts` and the other anchor probes in the WHY pages | each anchor resolves. |
| `rg -n "SUPERSEDED" docs/reference/competitive-analysis.md` and `rg -n "Исторический текст" docs/что-такое-ноковбой.md` | both historical banners present. |
| `bun scripts/verify-roadmap.ts` | exit 0; the active plan has no completed features to verify. |
| `bun turbo typecheck --force` | **14 successful, 14 total** after `bun install --frozen-lockfile` and `bun run --cwd packages/nutausik build` (types for `@nocowboy/nutausik/mcp`). |
| `rg -n "docs/ru|README.ru" docs/README.md README.md` | the new bilingual pages are linked from the root README and the docs index. |

Raw gate output:

```text
$ bun run docs:check
$ bun run version:check && bun run scripts/generate-docs.ts --check
$ bun run scripts/version-check.ts --check
PASS version 1.26.8 (package, finished, roadmap, changelog)
Loaded 351 features across 64 versions (2 active)
✅ Generated docs are in sync with docs/roadmap.json
✅ known-issues.md version matches packages/opencode/package.json (1.26.8)
```

## Limits of this pass

- The inventory is a classification, not a proof that every sentence in 660
  documents is current. Files that contradict the code and were known at ticket
  time were rewritten or superseded; the rest were classified by ownership.
- Generated pages were not touched by hand. If a generated page still carries a
  stale title, the fix belongs to its roadmap row or merge proof, not to this
  item.
- Competitor claims are dated. They will go stale; the date and the source are
  part of the claim.
