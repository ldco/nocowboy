# Roadmap isolation — one branch and worktree per item

> Generated from docs/roadmap.json — part of the NoCowboy verification system.

## Problem

`/roadmap` implemented every stage in the human's working tree. A half-finished
stage leaked into the next one, two workers in parallel overwrote each other, and
abandoning a broken stage meant touching the code the user was editing. The run
also had no mechanical connection between "reviewer passed" and "the branch was
merged": the roadmap could say `done` while the work existed only in a dirty
tree.

## Design

Every roadmap item gets an isolated git worktree and branch:

```
.nocowboy/worktrees/<item-id>     worktree directory
task/<item-id>                    branch, based on the trunk at start
```

The directory is added to `.git/info/exclude` on first use (no tracked
`.gitignore` edit), so the worktree never shows up as repository noise.

The command palette entry and the [FINISH ROADMAP] button are reachable from
every project, so `/roadmap` first checks that `docs/roadmap.json` exists and
has features. Without it the command answers locally ("no roadmap to run") and
arms no goal — otherwise an unbounded run would have no deterministic completion
signal and could judge-loop or invent work. `status` and `clear` still work, so
a stale goal can always be cleared.

The base branch is recorded in git config (`branch.<name>.nocowboyBase`), the
same way the sandbox orchestration records it. A branch created with
`git worktree add -b` has no memory of its origin, and guessing `main` is how
merge-back used to fail.

### Lifecycle

1. **Provision** — `worktree(action="start", id="<item>")` creates the worktree.
   The harness also provisions it before resuming a roadmap stage, so the
   conductor does not depend on remembering a git command. The call is
   idempotent: after a crash it re-attaches to the existing branch instead of
   creating a second one.
2. **Work** — the conductor passes the directory to both subagents:
   `task(subagent_type: "worker", directory: "<dir>", ...)` and the same for the
   reviewer. The `task` tool loads an instance for that directory, so the
   child's read/edit/write/shell tools resolve paths there while the parent
   keeps the human's workspace. Background subagents are registered in the
   parent's job state and inject their completion into the parent session in the
   parent workspace; only the work itself runs in the worktree.
3. **Verify** — `worktree(action="finish", id="<item>", verify=[...])` runs the
   supplied commands in the worktree before touching the trunk. A failing
   command aborts the finish and leaves the branch intact.
4. **Integrate** — `finish`:
   - commits the worktree's pending work;
   - commits roadmap metadata (`docs/roadmap.json`, `docs/ROADMAP.md`,
     `docs/CHANGELOG.md`, `docs/BACKLOG.md`, `docs/features`, `docs/attestations`) from the trunk, so the
     stage's status update is not lost. That metadata commit uses `--no-verify`:
     the branch commit already ran the repository hooks, and the post-merge
     `verify-roadmap` is authoritative — re-running the full hook suite on
     metadata would execute every feature's tests twice per stage;
   - rebases the task branch onto the trunk's **current** HEAD (the previous
     parallel item may have merged while this one was working);
   - fast-forward merges (`--ff-only`) — never a forced or non-fast-forward
     merge;
   - removes the worktree and deletes the branch.
5. **Abandon** — `worktree(action="abort", id="<item>")` discards a blocked or
   abandoned stage.

A rebase conflict returns the conflicted files and leaves everything in place;
the metadata commit made by that `finish` is rolled back, so the trunk never
records a stage that did not merge. The conductor resolves inside the worktree
and calls `finish` again. A dirty trunk is refused unless every change is
roadmap metadata, so unrelated uncommitted work is never silently committed.

The isolation instruction reinforces that rule: the conductor must never move,
stash, revert, or commit changes it did not make. If it created edits in the
trunk by mistake, it may move only those into the item worktree; otherwise it
stops and reports the blocking files so the human can commit or stash them.

### Two post-merge audits

Both run automatically; neither is a step the conductor may skip.

1. **Merge integrity (audit #1)** — inside `finish`, synchronously. It checks
   that HEAD is exactly the branch tip, the tip is in the trunk's history, the
   merged tree equals the branch's tree, and the trunk is clean. Any failure
   rolls the trunk back to the pre-merge commit and keeps the worktree/branch;
   the stage is not done and nothing is claimed as merged.
2. **Whole roadmap (audit #2)** — after `finish` moves the item to
   `merged` and the docs are regenerated, the **harness runs it
   automatically** in the trunk (the `roadmap_audit` tool exists for manual
   re-runs and status). It runs the project's full roadmap verifier (for this
   repo, `bun run scripts/verify-roadmap.ts`), which executes the verify
   directives of **every done and merged feature**, not just the new one.
   PASS promotes every merged item to `done` and archives it; FAIL returns
   them to `in_progress` with the failure recorded. It refuses to run while an
   item is still `in_progress` (that item's verify would be skipped) unless
   forced.

Audit #2 is enforced by state, not by memory: a successful `finish` increments
`mergedSinceAudit` in the session goal, an item sitting in `merged` marks the
audit due, and a rise in completed work above `auditBase` also marks it due. While it is due, `worktree start`
refuses to start new work and the autopilot continuation replaces "start the
next item" with the audit result or a "run the audit" instruction. Items already
in flight may still finish and merge; the next audit covers every merge since the
last passing one. A failed attempt at the same HEAD/done state is not re-run by the harness, so a
fix must be committed (new HEAD) or the tool run manually. When no verifier can
be resolved at all the audit fails closed and the continuation tells the
conductor to re-run `roadmap_audit(action="run", command="<project check>")`
with the project's full verification command. A passing audit
records its done count and clears the merge debt; a failed audit leaves the gate
closed.

### The completion gate

The autopilot loop runs audit #2 *before* it decides the roadmap is finished, and
it only clears the goal when `runShouldEnd(goal, summary, auditDue)` is true —
that is, every item is terminal, nothing is in `in_review` or `merged`, **and** the last
merge has passed the whole-roadmap audit. Without this, a run that merged its final item would declare
"roadmap complete" while that merge was never verified against the rest of the
roadmap. The audit is debt-based (`mergedSinceAudit` / `merged` /
`done > auditBase`), so it
runs once per merged item, not once per turn; a failed audit at an unchanged
HEAD/done is not re-run (the conductor must fix and commit, or re-run manually),
and the stall guard bounds the loop.

Cost, measured in this repo: a full `scripts/verify-roadmap.ts` run is ~2.5 min
(90 test directives). Audit #2 therefore adds ~2.5 min per merged item. Override
the command (`roadmap_audit(action="run", command="...")`) or set
`NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS` to trade strictness for speed.

### Concurrency — a parallel batch by default

A roadmap run works in batches. `/roadmap --parallel N` (clamped to 8) sets the
batch width; the default is 4, and `--parallel 1` restores the sequential mode.
Every item in the batch gets its own worktree and branch, and its own worker.
**Parallelism requires isolation**: `--no-isolate` forces the sequential path
regardless of `--parallel`, because workers without their own worktrees would
overwrite each other in the human's tree (an explicit `--parallel` is still
stored and becomes effective when isolation is re-enabled).

The concurrency comes from the conductor issuing **one `task(worker)` call per
item in the same assistant message**: same-message tool calls execute
concurrently (the AI SDK runs them with `Promise.all`), so the batch is genuinely
parallel without the experimental background-subagent flag. The conductor then
issues the reviewers the same way and finally calls `finish` one item at a time,
in roadmap order: each merge rebases on the previous one, so later items cannot
silently drop earlier work. The old protocol said "wait for its report" and
"one stage per turn", which is exactly the sequential behaviour this replaces —
the continuation and the `autopilot.txt` conductor now state the batch rule in
the imperative and carry the width (`PARALLEL W`) into every turn.

Roadmap metadata (`docs/roadmap.json` and the generated docs) stays in the
trunk. The conductor marks the batched items `in_progress` in the main
workspace and does not run `scripts/generate-docs.ts` inside an item worktree,
so parallel branches only bring code and `docs/features/<id>.md` to the merge
and do not all fight over the same roadmap file.

`/roadmap --no-isolate` keeps the old in-place behaviour for projects where git
worktrees are unavailable. If provisioning fails, the continuation says
`ISOLATED WORKTREE UNAVAILABLE` and requires the reason to be recorded — it
never pretends isolation happened.

## Files

- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — pure planner,
  parsers, and the synchronous git runner.
- `packages/opencode/src/nocowboy/tool/worktree.ts` — the `worktree` tool.
- `packages/opencode/src/nocowboy/tool/roadmap-audit.ts` — audit #2 in the trunk.
- `packages/opencode/src/tool/task.ts` — optional `directory` for subagents.
- `packages/opencode/src/nocowboy/session/autopilot.ts` — isolation protocol in
  every autopilot continuation.
- `packages/opencode/src/nocowboy/session/prompt.ts` — `/roadmap` flags and
  harness-side worktree provisioning.

## Verification

- `bun test test/nocowboy/task-worktree.test.ts` — planner, parsers, start /
  finish / abort against real temporary repositories, verification gate,
  conflicts, trunk safety.
- `bun test test/nocowboy/worktree-tool.test.ts` — tool dispatch, cleanup, and
  the audit barrier between stages.
- `bun test test/nocowboy/roadmap-audit-tool.test.ts` — audit #2: verifier
  command resolution, pass/fail persistence, in-progress refusal, force mode.
- `bun test test/tool/task.test.ts` — foreground and background subagents in an
  isolated directory, and rejection of paths outside the project.
- `bun test test/nocowboy/autopilot.test.ts` — the continuation carries the
  exact worktree, the `directory` requirement, review → finish → merged, and the
  audit-required instruction.
- `bun test test/nocowboy/goal.test.ts` — audit debt and baseline persistence.
