# harness-merge-proof — one proof artifact per merge

Status: implemented on `task/harness-merge-proof`.

The merge artifact used to prove only that a fast-forward merge landed a branch
(`head` + `tree`). It did not prove that anyone reviewed the code, that the
feature's own verify directives ran on the tree that merged, or that the
acceptance criteria were covered. Version 2 closes those three holes by making
the artifact a chain: **review → verify → merge**, all describing the same tree,
all enforced at one gate.

## Artifact

One file per item, unchanged path:

```
docs/attestations/merge-audits/<id>.json
```

```jsonc
{
  "version": 2,
  "feature": "<roadmap item id>",

  "review": {
    "verdict": "APPROVED" | "REJECTED",
    "reviewer": { "agent": "reviewer", "model": "<provider>/<model>" },
    "author":   { "agent": "worker",   "model": "<provider>/<model>" },
    "reviewed_tree": "<tree sha the reviewer read>",
    "ac":     [{ "id": "AC1", "status": "pass" | "fail" | "n/a", "evidence": "<reason>" }],
    "checks": [{ "id": "security|data|ui|infra|deps|architect_signoff",
                 "status": "pass" | "fail" | "n/a", "evidence": "<reason>" }],
    "at": "<iso timestamp>"
  },

  "verify": {
    "tree": "<tree sha verified>",
    "commands": [{ "cmd": "bun test test/x.test.ts", "exit": 0, "duration_ms": 1234 }],
    "at": "<iso timestamp>",
    "source": "finish"
  },

  "merge": {
    "branch": "task/<id>",
    "merged_sha": "<branch tip>",
    "head": "<trunk HEAD right after the ff-merge>",
    "tree": "<trunk tree>",
    "at": "<iso timestamp>",
    "checks": [{ "name": "tree-matches-branch", "ok": true, "detail": "..." }]
  }
}
```

**The chain invariant**: `review.reviewed_tree === verify.tree === merge.tree`.
A section for another tree is *stale*, not partial proof, and the transition is
refused. `review.reviewed_tree` is the worktree content the reviewer read
(computed through a temporary index, so uncommitted work is included). `finish`
commits that content, rebases it, verifies the rebased tree, and fast-forwards,
so all three describe the same content.

### Where the review section comes from

The review section is written only by the reviewer-only tool `review_verdict`
(`packages/opencode/src/tool/review_verdict.ts`). The tool is filtered out of
every other agent's tool list in `src/tool/registry.ts`, and it also refuses when
`ctx.agent !== "reviewer"`. It stages the review under
`.nocowboy/worktrees/.sessions/<id>.proof.json` (git-excluded) so the proof file
never changes the tree it describes. The harness (`finish`) composes the final
`docs/attestations/merge-audits/<id>.json` after the merge, so:

* a worker cannot call the tool and cannot author the review section;
* the reviewer can author only the review section (the tool writes nothing else);
* the artifact itself is written by `finish`, never by the reviewer or worker.

## Order of operations in `finish()`

1. **Pre-flight** — locate the root/worktree/branch, refuse a human-owned backlog
   deletion, commit the worktree's pending work.
2. **Review gate** (`finishGate`) — the item is `in_review` and the reviewer's
   staged verdict is APPROVED, covers every AC, is cross-model, and its
   `reviewed_tree` equals the worktree's current content tree. Missing/rejected/
   stale/self-review verdicts stop here; the trunk is untouched.
3. **Stage metadata** — mark the item `in_review` and commit roadmap metadata.
4. **Audit-diff gate** — `scripts/verify-roadmap.ts --changed=<stage files>`
   (never `--all`). A new confirmed finding blocks the merge.
5. **Rebase** onto the current trunk.
6. **Tree chain** — if the rebase changed only harness metadata paths
   (`docs/roadmap.json`, `docs/attestations/**`, generated views), the same
   verdict is re-anchored to the rebased tree. If any code path changed, the
   verdict is stale and the merge is refused (the worktree is left rebased for a
   re-review).
7. **Verify (once)** — read `feature.verify` from the roadmap, compile it
   (`file`/`grep`/`test`/`typecheck`/`cmd` plus bare command strings), and run it
   on the rebased worktree with a hard timeout. No runnable directive, a red
   command, a timeout or a cancel aborts **before** the merge. A green result is
   cached in the staging file keyed by tree + command list; a retry on the same
   tree reuses it (one run per item).
8. **Fast-forward merge** and roll back the trunk on any failure.
9. **Audit #1** (`evaluateMergeAudit` + the level-A changed-scope verifier). A
   failure rolls the trunk back; the worktree and branch are kept.
10. **Write the merge section** and compose the version-2 artifact, then
    `markFeatureMerged`. The `merged` status is only written while the artifact's
    `head`/`tree` still equal the trunk, so a metadata-only status write cannot
    claim a merge.

`verify` runs strictly after the rebase and strictly before the ff-merge.

## Refusal matrix

| Situation | Where | Result |
|---|---|---|
| No reviewer verdict | `approve` / `finishGate` | refused: “no review verdict recorded … the reviewer must call review_verdict” |
| `verdict: REJECTED` | `approve` / `finishGate` | refused: “the reviewer verdict is REJECTED, not APPROVED” |
| Reviewer model == author model | `review_verdict`, `approve`, `finishGate`, artifact validator | refused: “self-review refused: reviewer and author both run on …” |
| Review written by a non-reviewer agent | `review_verdict`, `approve`, `finishGate` | refused: “the review section must be written by the reviewer agent” |
| `reviewed_tree` != current tree | `approve` / `finishGate` / `finish` after rebase | refused: “stale review: the reviewer covered tree X, but … Y” (with the changed code paths named) |
| AC empty or any AC `fail` | `approve` / `finishGate` / artifact validator | refused; every AC needs a non-empty reason |
| Required domain check missing | `review_verdict` | refused, naming the domain and why the changed paths require it |
| `architect_signoff` without alternatives/rollback | `review_verdict` | refused: “must name the alternatives and the rollback path” |
| No feature in the roadmap | `finish` | refused: unverifiable stage |
| `feature.verify` empty / unsupported | `finish` | refused: “no runnable verify directives” |
| Verify command exits non-zero | `finish` | refused before the merge; trunk untouched; worktree kept |
| Verify timeout / cancel | `finish` | refused before the merge; trunk untouched; worktree kept |
| Artifact version 1 on a new transition | `markFeatureMerged` / `markFeatureDone` | refused: “version 1 … cannot authorize a new transition” |
| Incomplete version-2 artifact | `markFeatureMerged` / `markFeatureDone` / audit #2 | refused, naming the missing/broken section |
| Stale artifact (tree/HEAD mismatch) | `markFeatureMerged` / `markFeatureDone` | refused: “audited HEAD/tree … but the trunk is …” |
| Artifact `feature` != item id | reader | refused |

## Backward compatibility (v1 artifacts)

Merges recorded before this feature have version-1 artifacts (merge identity +
audit checks only). The migration rule is explicit and encoded in
`verifyMergeArtifact`:

* **History mode** (audit #2, reconciliation) accepts a version-1 artifact: the
  merge commit and audited head must be ancestors of HEAD. It is returned with
  `legacy: true`. This keeps the finished archive from being re-opened
  retroactively.
* **Transition mode** (any new `merged`/`done` write) refuses version 1. A new
  merge must carry the full v2 review+verify+merge chain.

So old history is read-only proof; new merges are held to v2.

## Orchestration flow (conductor)

1. `worktree(action="start", id="<id>")` — create the worktree/branch.
2. Worker implements, tests, commits (or leaves it committed by `review`).
3. `worktree(action="review", id="<id>")` — commits the work, marks `in_review`,
   commits roadmap metadata and rebases the worktree onto the trunk **before**
   the reviewer runs.
4. Spawn the reviewer with `directory="<id worktree>"`. The reviewer reads the
   diff and the acceptance criteria, then calls:

   ```
   review_verdict({
     feature: "<id>",
     verdict: "APPROVED" | "REJECTED",
     ac:    [{ id, status: "pass"|"fail"|"n/a", evidence }],
     checks:[{ id: "security"|"data"|"ui"|"infra"|"deps"|"architect_signoff",
               status, evidence }]
   })
   ```

   The tool computes `reviewed_tree` from the worktree, validates the domain
   checklist for the changed paths, refuses a self-review, and stores the review
   section in `.nocowboy/worktrees/.sessions/<id>.proof.json`.
5. `worktree(action="approve", id="<id>")` — refuses unless the verdict is
   APPROVED, covers every AC, is cross-model, and is current.
6. The harness sees the approval at the next step boundary and runs `finish`
   itself (rebase → verify once → ff-merge → audit #1 → artifact → `merged`).
   Nothing in this path calls the full roadmap audit; `roadmap_audit` runs at the
   end of the run (audit #2, history mode) and promotes `merged` → `done`.

## AC → evidence (tests)

| AC | Test |
|---|---|
| REJECTED/missing/stale/self-review refused; APPROVED passes | `test/nocowboy/task-worktree.test.ts` → “merge proof gates” (REJECTED, stale, self-review) and “approves only an in_review item with a current APPROVED verdict”; `test/nocowboy/merge-artifact.test.ts` → “review approval” |
| Verify after rebase, before merge; red/empty blocks, trunk untouched | `task-worktree.test.ts` → “runs the feature's verify directives … and refuses to merge on failure”, “refuses to merge a feature with no runnable verify directive” |
| `verify.tree` = `reviewed_tree` = merge tree; stale rejected | `merge-artifact.test.ts` → “proof chain”; `task-worktree.test.ts` → “records a merge-audit artifact …”, “accepts merged only with a complete proof …” |
| `markFeatureMerged`/`markFeatureDone`/audit #2 refuse without full proof | `task-worktree.test.ts` → “refuses a status-only merged write …”; `archive.test.ts` → “refuses a direct done write …”; `roadmap-audit-tool.test.ts` → “refuses to promote a merged item whose proof is not the complete v2 chain” |
| One verify run per item, reused on tree match | `task-worktree.test.ts` → “reuses the verify result when the rebased tree is unchanged” |
| No full `--all` in finish; timeout/cancel leaves no merge | `task-worktree.test.ts` → audit-gate tests (use `--changed`), “times out a frozen verification”, “cancels …” |
| Worker cannot write the artifact; reviewer writes only review | `merge-artifact.test.ts` → staging writes (non-reviewer and self-review refused); tool registration filter |
| Typecheck and tests green | `bun run typecheck`, `bun run script/test-runner.ts nocowboy` |

## Files

- `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — v2 schema, validation, staging, domain checklist, v1 legacy read, mode-aware `verifyMergeArtifact`.
- `packages/opencode/src/nocowboy/roadmap/verify.ts` — `compileVerify` for `feature.verify`.
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — review gate, finish ordering, verify reuse, metadata-only re-anchor, reconcile from staging only.
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — `markFeatureMerged` backfill requires a proof.
- `packages/opencode/src/tool/review_verdict.ts` + `src/tool/registry.ts` — reviewer-only verdict tool.
- `packages/opencode/src/agent/prompt/reviewer.txt`, `reviewer.ru.txt` — reviewer instructions.
- Tests under `packages/opencode/test/nocowboy/`.
