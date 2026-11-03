# Roadmap run: the backlog is out of scope and interrupted work resumes

> Generated from docs/roadmap.json — part of the NoCowboy verification system.

## Problem

A `/roadmap` run drifted in two independent ways, and both were silent:

1. **The backlog was mistaken for the roadmap.** The recorded goal said "the
   roadmap (docs/roadmap.json)", but nothing forbade reading
   `docs/backlog/**`; a conductor that opened the backlog found 41 open ideas,
   reasoned that they were "the remaining work", found no priority for them, and
   concluded the run had "nothing actionable" while `docs/roadmap.json` still
   carried four `in_progress` and twenty-one `planned` items. The turn was
   spent reasoning about work that was never armed, and the actual roadmap was
   left untouched.
2. **A restart started over instead of resuming.** The process can die at any
   point — crash, kill, freeze, reboot — including between `worktree start` and
   the roadmap metadata write. The next process looked only at roadmap status:
   when the row still said `planned`, it took "the next item" and left the
   half-finished worktree behind. Work already on disk was treated as free work.

## Design

### The scope wall is part of the goal and of every continuation

`DEFAULT_ROADMAP_SCOPE` now names the wall explicitly ("docs/backlog/** is a
triage parking lot, never part of this run"), so even a restored or re-armed
goal carries it. `Autopilot.scopeInstruction()` repeats it in every roadmap
continuation:

- the run implements statuses `planned`/`in_progress` of `docs/roadmap.json`
  only;
- never import, promote, edit, plan or implement a backlog item in the run;
- a backlog idea becomes runnable only after a human promotes it into
  `docs/roadmap.json` (`/backlog-promote`) — a separate, human-owned action;
- a full backlog never blocks completion and never extends the run.

The conductor template (`autopilot.txt`) carries the same wall as its own
section, plus the failure mode it prevents: reading the backlog "to understand
the project" and then treating it as scope.

### Resume is checked before any new item

`Autopilot.resumeInstruction()` names the four durable signals of interrupted
work:

1. `worktree(action="status")` — a prepared branch/worktree is work in flight;
2. an `in_progress` row in `docs/roadmap.json` is where the previous process
   stopped;
3. `git status --short` / `git log --oneline -5` inside that worktree — uncommitted
   edits and `task/<item>` commits are progress to continue;
4. the item's NUTAUSIK task progress (`nutausik_task_progress`) names the next
   unfinished step.

It is carried by the conductor template and by the **first** continuation of a
run (the only turns that need to bootstrap an unfamiliar run). Later turns do
not repeat it: the harness has already resolved the batch and its worktrees
(`resumeBatch` + `TaskWorktree.ensure`), so the continuation states that exact
work instead of asking the model to rediscover it.

The rule is explicit: never start a new roadmap item while an `in_progress`
item, an existing task branch/worktree, or uncommitted item work exists; resume
the same worker with `task_id` (or review its output) instead of launching a
second one.

### The harness leads the batch with resumable work

`Autopilot.resumeBatch()` makes the resume signal structural, not just text.
When nothing is `in_progress` (the crash hit before the metadata write), the
harness reads the task worktrees on disk and puts their actionable ids first in
the batch, then fills the width with dependency-ready items. Stale worktrees for
terminal rows are dropped. Without this, the continuation would name the next
untouched item while the interrupted branch sat orphaned in
`.nocowboy/worktrees/`.

### Continuing a run never replays the template

A roadmap run is project state (`docs/roadmap.json` + task worktrees), not
session state. When a new task starts "finish roadmap" while a run is already
live in another top-level session of the same project, the handler hands the
goal over (`GoalService.transfer`) and the caller delivers
`Autopilot.resumeHandoff` — the exact in-flight items, the resolved batch, the
worktrees and the gate — instead of the 16 KB conductor template. A busy source
session is refused with a pointer to it, so two conductors can never drive the
same roadmap.

### Act, do not narrate

The conductor template now states that every turn starts with a tool call: no
preamble, no plan narration, no self-reflection about what is "about to do". A
turn that only reasons about the roadmap has done nothing.

## Verification

- `packages/opencode/test/nocowboy/autopilot.test.ts` — scope wall and resume
  sections in the conductor template, `scopeInstruction`/`resumeInstruction`
  content, roadmap-only inclusion in the continuation (a custom goal gets
  neither), and `resumeBatch` ordering: `in_progress` wins, an existing worktree
  leads the ready items, stale worktrees are dropped, duplicates collapse, the
  width caps the fill.
- `packages/opencode/test/nocowboy/goal-command.test.ts` — the recorded goal
  carries the backlog wall, so a resumed run cannot reinterpret the backlog.
