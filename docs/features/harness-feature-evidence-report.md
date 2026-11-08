# harness-feature-evidence-report — feature evidence report

> Hand-written ticket. Ownership is structural: the generator owns a page only
> when its first blockquote directly under the title is the exact generated
> note. This page quotes `Generated from docs/roadmap.json` in prose and in an
> example block, so it is preserved. Deleting this file is what lets
> `generate-feature-docs` emit the proof-derived page once the merge proof is
> recorded by `finish`.

A completed roadmap item used to get `docs/features/<id>.md` generated from
`roadmap.json`, ending in `File existence: ✅ not tracked` — a page that said
nothing a reader could not already guess. The merge proof already records the
evidence: reviewer verdict, AC evidence, verify commands with exit codes, and
the merged commit/tree. This item turns that proof into the human report.

## Summary

- New `packages/opencode/src/nocowboy/roadmap/evidence-report.ts` builds
  `docs/features/<id>.md` **from** `docs/attestations/merge-audits/<id>.json`,
  never from `notes`, and writes a JSON sidecar next to it.
- The report carries: summary, changed files with diffstat, verify commands and
  exit codes, an AC table, the reviewer verdict with agent/model/`reviewed_tree`,
  domain and merge checks, risks, rollback and explicit unchecked zones.
- **Trust boundary, two tiers.** A complete v2 proof yields a `complete`
  report. A v1 (merge-only) or partial/stale proof yields an `INCOMPLETE` report
  that renders only recorded fields and lists every missing section under
  `## Proof status`, Risks and Unchecked zones — no verdict or AC string is
  invented. A missing, malformed or foreign proof produces no report at all.
- `scripts/generate-feature-docs.ts` writes both tiers (the explicit run),
  and never overwrites a hand-written ticket. Without any proof it regenerates
  the roadmap-derived page, but the old placeholder is gone.
- **One ownership rule.** `isHandWrittenFeaturePage` decides whether a page is
  the human's. A generated page is exactly `# title`, a blank line, then the
  exact generated note as a blockquote; a page that merely quotes the marker in
  prose, inline code or an example block is hand-written and preserved. Both
  `writeFeatureReports` and `generate-feature-docs` use that one predicate.
  `scripts/generate-docs.ts` refreshes **complete** reports in its write mode so
  the automatic commit hook cannot rewrite the whole feature archive from
  version-1 history.
- Both entry points register the page as `verify: file docs/features/<id>.md`
  plus a companion `verify: grep` for the generated marker, so audit #2 fails
  when the report is missing **or empty** (`type: file` alone cannot see an
  empty file).
- Rendering is shared with `audit/release-report.ts`: `renderMarkdownDocument`,
  `renderMarkdownTable` and `markdownCell` are exported there, the audit report
  was refactored onto the same table renderer, and `evidence-report.ts` defines
  no markdown renderer of its own.

## Changed files

| path | change |
| --- | --- |
| `packages/opencode/src/nocowboy/roadmap/evidence-report.ts` | new — proof loading (complete/incomplete), pure renderer, structural ownership predicate, verify wiring, batch writer (928 lines) |
| `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` | exports the shape guards (`isAcEvidence`, `isDomainCheck`, `isIdentity`, `isVerifyCommandResult`) so the report has one source of truth for what a proof contains (+18/−14) |
| `packages/opencode/src/nocowboy/audit/release-report.ts` | exports the shared renderer (`markdownCell`, `renderMarkdownTable`, `renderMarkdownDocument`) and uses it for every audit table (+130/−45) |
| `scripts/generate-feature-docs.ts` | rewired: complete and INCOMPLETE proof pages, roadmap fallback without placeholders, the shared ownership predicate, `--date` / `--feature` (+246/−51) |
| `scripts/generate-docs.ts` | write mode refreshes complete proof reports; incomplete proofs are left to the explicit generator (+18/−0) |
| `packages/opencode/test/nocowboy/feature-evidence-report.test.ts` | new — sections, proof-vs-notes, determinism, incomplete/missing/foreign, marker-quoting ownership regression, verify wiring, audit #2 subprocess (526 lines) |
| `packages/opencode/test/nocowboy/docs-gen.test.ts` | new — generator end to end: complete proof, v1 INCOMPLETE page, legacy fallback, marker-quoting guard, idempotence (238 lines) |

Code diffstat without this page: `7 files changed, 2104 insertions(+), 110 deletions(-)`.

## Verify commands

| command | exit | evidence |
| --- | ---: | --- |
| `cd packages/opencode && bun run typecheck` | 0 | `$ tsgo --noEmit` — no diagnostics |
| `cd packages/opencode && bun run script/test-runner.ts feature-evidence-report docs-gen` | 0 | `2 files \| 2 passed \| 0 failed \| 0 flaky \| 4.1s` |
| `cd packages/opencode && bun run script/test-runner.ts release-report merge-artifact task-worktree docs-regen roadmap-verify roadmap-audit generate-docs` | 0 | `8 files \| 8 passed \| 0 failed \| 0 flaky \| 14.5s` |
| `bun run docs:check` | 0 | `PASS version 1.25.0 …`, `✅ Generated docs are in sync with docs/roadmap.json`, `✅ known-issues.md version matches …` |
| `bun scripts/audit-baseline-guard.ts` | 0 | `audit baseline guard: OK (no entries dropped for files invisible to this tree)` |
| `bun scripts/ownership-manifest.ts --check` | 0 | `✅ ownership manifest in sync: 14 owned, 38 adapted, 6 generated patterns, 7 call sites` |

Ownership probes on temp repositories (`/tmp/nocowboy/ownership-probe.ts`):

```json
{
  "probe1_hand_written_quoting_marker": {
    "written": [],
    "blocked": ["probe"],
    "preserved_byte_identical": true
  },
  "probe2_generated_page": {
    "written": ["docs/features/probe.md"],
    "contains_new_title": true,
    "contains_old_title": false
  }
}
```

The first page quotes `Generated from docs/roadmap.json` in prose and inside an
example block; it is preserved byte-for-byte and reported as `blocked`. The
second page carries the generated note directly under its title; it is replaced
with the fresh report.

`docs:check` runs `version:check` and `generate-docs.ts --check`; it does not
write anything. The full `bun run script/test-runner.ts nocowboy` sweep (473
files) was interrupted twice (operator abort, then a session switch) after
printing 346 files as PASS and no failure; the 18 tests covering every module in
this diff are green above.

Real report for an existing merged item (`harness-merge-proof`, version-1 proof
→ INCOMPLETE by design), written outside the tree with
`buildFeatureEvidenceReport({ output: "/tmp/..." })`:

```json
{
  "status": "incomplete",
  "date": "2026-11-08",
  "commit": "61d5dd240200d5b3e87926ca69d30b1e7674bb79",
  "sections": ["## Proof status", "## Summary", "## Changed files", "## Verify commands",
               "## Acceptance criteria", "## Reviewer verdict", "## Risks", "## Rollback",
               "## Unchecked zones"],
  "incomplete_reasons": ["the artifact is version 1 (merge-only): it records the merge but no review or verify section"],
  "changed_files": 19,
  "sidecar": "/tmp/nocowboy/report/harness-merge-proof.json"
}
```

The rendered page begins:

```markdown
> Generated from docs/roadmap.json and an INCOMPLETE merge proof. This page is not evidence that the item was reviewed or merged.

- **Proof status:** **incomplete**

## Proof status

**INCOMPLETE** — the proof cannot back a completed-feature report:

- the artifact is version 1 (merge-only): it records the merge but no review or verify section

## Summary

- Verdict: **not recorded** by the proof.
- Verify commands: none recorded
- Changed files: 19 file(s), +2416 / -325
```

A complete v2 proof was exercised by the fixture: two builds with the same
proof/date produced byte-identical markdown and sidecar
(`sha256 67501f5d…ff0b` / `08e1ccc9…5cb3`), all nine sections, no placeholders.

## Acceptance criteria

| AC | status | evidence |
| --- | --- | --- |
| 1. every required section, no placeholders | pass | `feature-evidence-report.test.ts` asserts Summary, Changed files, Verify commands, Acceptance criteria, Reviewer verdict, Risks, Rollback, Unchecked zones (plus Proof status for incomplete) and rejects `not tracked`, `No description available`, `_No files tracked._`. |
| 2. built from the proof, not `notes` | pass | test writes `notes: "NOTES_MUST_NOT_APPEAR"` and asserts the markdown omits it while containing the proof's `EVIDENCE-FROM-PROOF` and reviewer model; the real report above shows the proof's commit/diff, not roadmap prose. |
| 3. byte-identical output + JSON sidecar | pass | two builds with the same proof/date produce equal sha256 for markdown and sidecar; `docs/features/<id>.json` is written next to the page with `feature`, `status`, `commit`, `changed_files`. Date defaults to the proven commit date. |
| 4. `type: file` verify entry; missing/empty fails | pass | `reportVerifyDirective` adds `{type:"file",path:"docs/features/<id>.md"}`; a companion grep on the generated marker makes an empty file fail too. The test runs the real `scripts/verify-roadmap.ts --all`: missing → exit 1 + `FAIL finish-report`, empty → exit 1, non-empty → exit 0. |
| 5. renderer reused, no duplicate | pass | `evidence-report.ts` imports `renderMarkdownDocument`/`renderMarkdownTable`/`markdownCell` from `../audit/release-report`; a source test rejects a local `renderMarkdownTable`/`renderMarkdownDocument` definition, and the audit report now renders all its tables through the same helper (its suite is green). |
| 6. typecheck, tests, `docs:check` green | pass | command table above. |

## Reviewer verdict

Pending. The reviewer stage runs after this worktree; `finish` composes the
review + verify + merge chain into
`docs/attestations/merge-audits/harness-feature-evidence-report.json`. This page
does not invent a verdict — the generated report for the item will cite the
recorded one verbatim.

## Risks

- The report is only as strong as the proof. Version-1 items render an
  `INCOMPLETE` page by design; they stay non-evidence until a v2 proof exists.
- The generated page's verification depends on the marker phrase
  `Generated from docs/roadmap.json`; changing the renderer note without the
  directive would make audit #2 report a false failure. The marker is a single
  exported constant (`FEATURE_DOC_MARKER`) used by both sides. Ownership does
  not use that constant: it compares the exact first blockquote against the
  notes `renderMarkdownDocument` emits (plus the two exact legacy notes), so a
  ticket that quotes the marker cannot be mistaken for a generated page.
- A hand-written page whose first blockquote happens to be byte-identical to a
  generated note is treated as generated. That is the documented contract: the
  note is the ownership claim, not a string found anywhere in the body.
- Domain coverage is reported, not enforced, by this item: a required check that
  the review never recorded appears under Risks and Unchecked zones, while the
  proof gate that rejects such a review lives in `merge-artifact.ts`.
- The changed-files diff is `merged_sha^..merged_sha`. `finish` commits a stage
  as one commit, so this is the whole feature; a branch that carried its own
  commits beforehand reports only the final one. This limitation is stated in
  every report's unchecked zones instead of being hidden.
- The automatic `generate-docs` path only rewrites complete reports, so the
  existing archive is not churned on every commit. Running
  `generate-feature-docs` explicitly is what converts v1 items to INCOMPLETE
  pages.

## Rollback

- `git revert --no-edit <merge commit>` — remove the feature from the trunk.
- Remove the two new test files, `evidence-report.ts` and the added exports in
  `merge-artifact.ts`; revert the renderer exports in `release-report.ts` and
  the imports in both scripts. The audit report's tables return to their inline
  form without changing its bytes.
- Existing `docs/features/*.md` pages are untouched by the rollback: the
  generator only rewrites pages that carry the generated marker.

## Unchecked zones

- Only `docs/features/<id>.md` and its JSON sidecar are generated; the audit
  report, ROADMAP.md and CHANGELOG.md keep their own generators.
- Runtime behaviour of a generated page (the TUI rendering of a ticket) is not
  exercised by this item.
- No v2 proof exists in this worktree, so the proof-derived page for this item
  is produced only after `finish`; the tests use a real fixture repo, a stale
  proof fixture and a real `verify-roadmap.ts` subprocess instead of fabricating
  an artifact in the repository.
