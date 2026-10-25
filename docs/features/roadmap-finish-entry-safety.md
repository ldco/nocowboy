# Roadmap finish entry safety

> Generated from docs/roadmap.json — part of the NoCowboy verification system.

## Problem

`/roadmap` is reachable from every project: the command palette entry and the
[FINISH ROADMAP] button do not know whether the checked-out repository is a
NoCowboy project with a roadmap. Three failure modes followed from that:

1. **No roadmap, but a run is armed.** With no `docs/roadmap.json` there is no
   deterministic completion signal, so the harness fell back to the LLM judge and
   an unbounded roadmap target. The conductor ran up to eight autonomous turns
   against a file that did not exist, and could pick unrelated NUTAUSIK tasks.
2. **The human's work in progress was relocated.** The isolation warning told
   the conductor to move every uncommitted trunk change into the item worktree
   and restore the main workspace. That silently commits someone else's WIP under
   a roadmap stage — the opposite of the promise that unrelated changes are never
   committed.
3. **A missing verifier had no way out.** When audit #2 could not resolve a
   whole-roadmap verifier it returned "could not run" forever. The gate correctly
   stayed closed, but the conductor was not told which action unblocks it.

## Design

### The entry point refuses to run without a roadmap

`handleRoadmapCommand` receives `hasRoadmap` from the dispatcher, which already
read the roadmap to establish the audit baseline. When it is `false` the command
answers locally, arms no goal, and starts no model turn:

```
No roadmap to run: docs/roadmap.json is missing, unreadable, or has no features
in this project. Create one with `nocowboy roadmap init`, or start a bounded run
with /autopilot <scope>.
```

`status` and `clear`/`stop` are handled before the guard, so a stale goal from a
deleted roadmap can still be inspected and cleared. `resume` is blocked like a
fresh run: there is nothing to resume without a roadmap.

### The conductor never touches work it did not create

The dirty-trunk warning now says that `finish` refuses to merge over the listed
paths, that they may be the human's own uncommitted work, and that the conductor
must not move, stash, revert, or commit changes it did not make. Only edits the
conductor created in the trunk by mistake may be moved into the item worktree;
anything else stops the stage and is reported for the human to commit or stash.

### A missing verifier fails closed with an instruction

`RoadmapAudit.runIfDue` keeps the audit pending (the gate must not open on an
unverified merge), but the continuation now names the way out:

```
Pick the project's full verification command and run the audit yourself:
roadmap_audit(action="run", command="<e.g. bun run test, npm test, make check>").
Do not mark the stage done and do not start new work until it passes.
```

## Verification

- `bun test test/nocowboy/goal-command.test.ts` — refusal without a roadmap,
  stale `status`/`clear` still working, no goal armed.
- `bun test test/nocowboy/autopilot.test.ts` — the dirty-trunk instruction
  forbids relocating changes the conductor did not make.
- `bun test test/nocowboy/roadmap-audit-tool.test.ts` — a project without a
  verifier fails closed and carries the exact unblock command.
