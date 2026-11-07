# Harness merge state integrity — `merged` is a transition, not a status edit

## Problem

Twice in 1.24.0 (`audit-baseline-budget-shrink`, `audit-ci-merge-gate`) the
harness recorded `merged` while the branch content never reached the trunk: the
worktree still held the work and the trunk did not contain the files. The merge
audit itself (`evaluateMergeAudit`) was correct — it already checked
`head-is-branch-tip`, `branch-in-trunk-history`, `tree-matches-branch` and
`trunk-clean-after-merge`, and rolled the trunk back on failure. The hole was
the state transition: the roadmap writer could write `merged` without any merge
or audit having run.

## Behaviour

`merged` is now a gated transition:

1. `worktree finish` fast-forward merges the task branch, then runs
   `evaluateMergeAudit` exactly as before.
2. Only when the audit passes does `finish` write a **merge-audit artifact**
   (`docs/attestations/merge-audits/<feature-id>.json`). The artifact records
   the trunk HEAD and tree the audit just saw, plus the merged commit SHA and
   every audit check.
3. The roadmap status writer (`markFeatureMerged` / `markFeatureDone`) reads
   that artifact before changing the status. In `transition` mode it requires:
   - the artifact exists and every recorded check passed;
   - `artifact.feature === <feature-id>`;
   - `artifact.merged_sha` is an ancestor of `HEAD`;
   - `artifact.head === git rev-parse HEAD`;
   - `artifact.tree === git rev-parse HEAD^{tree}`.
   Any mismatch is refused and the roadmap file is left byte-identical. A
   status-only write is impossible: without an artifact naming the current
   trunk, there is no transition.
4. `finish` commits the artifact in the same metadata commit as the `merged`
   status, so the proof and the claim cannot diverge in history.
5. Crash recovery (`reconcile`) writes the same artifact when it proves a
   branch already merged by history (`branch-in-trunk-history` +
   `branch-carries-own-commits`), and backfills it for rows merged before the
   artifact existed. It never fabricates proof for a branch that carries no
   commits of its own.
6. Audit #2 (`roadmap/audit.ts`) re-checks the artifact in `history` mode for
   every merged row that records `merged_sha`: the artifact must exist, match
   the recorded commit, and its audited head must be an ancestor of the audited
   trunk. A passing verifier cannot promote a merged row whose proof is missing.

On a failed merge audit the existing recovery is unchanged: the trunk is reset
to the pre-merge commit (with uncommitted trunk edits preserved in a stash),
the stage-metadata commit is uncommitted, and the worktree and branch are kept
for a retry.

## Artifact format

Path: `docs/attestations/merge-audits/<feature-id>.json` (committed).

```json
{
  "version": 1,
  "feature": "harness-merge-state-integrity",
  "branch": "task/harness-merge-state-integrity",
  "merged_sha": "<commit that carried the branch into the trunk>",
  "head": "<trunk HEAD the audit saw right after the merge>",
  "tree": "<git rev-parse HEAD^{tree} at the same moment>",
  "at": "2026-11-07T12:00:00.000Z",
  "source": "finish",
  "checks": [
    { "name": "head-is-branch-tip", "ok": true, "detail": "…" },
    { "name": "branch-in-trunk-history", "ok": true },
    { "name": "tree-matches-branch", "ok": true },
    { "name": "trunk-clean-after-merge", "ok": true }
  ]
}
```

`source` is `finish` for a real worktree merge and `reconcile` for
crash-recovery proof. `checks` must be non-empty and every `ok` must be true;
`writeMergeArtifact` refuses to record a failing audit.

Two verification modes exist in `merge-artifact.ts`:

- `transition` (the writer): the artifact must describe the **current** HEAD and
  tree. This is the state-only-write barrier.
- `history` (audit #2 and reconcile backfill): the artifact's merged commit and
  audited head must be ancestors of the current trunk. Later commits are
  expected here; the proof is about history, not the current tip.

## Invariants

- No artifact → no `merged` transition, even if the branch name is right.
- Stale artifact (different HEAD/tree) → refused.
- Artifact certifying a different commit than the writer claims → refused.
- Legacy normalization paths (`normalizeUnreviewedDone`, legacy in_review
  migration) still downgrade an existing terminal claim to `merged`; they never
  certify a new merge, and audit #2 still requires the proof artifact for any
  row that records `merged_sha`.

## Key files

- `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — artifact shape,
  read/write, transition and history verification.
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finish` records
  the artifact; `reconcile` writes recovery proofs.
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — `markFeatureMerged` and
  `markFeatureDone` refuse to write `merged` without proof.
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — audit #2 rejects merged
  rows without a matching artifact.

## Verification

- `bun test test/nocowboy/task-worktree.test.ts` — successful merge records and
  commits the artifact; a status-only write is refused; a matching artifact
  passes; a simulated metadata-only merge rolls the commit back and leaves the
  item in review.
- `bun test test/nocowboy/archive.test.ts` — direct `markFeatureDone` without an
  artifact is refused; with one it becomes `merged`.
- `bun run typecheck` — clean.
