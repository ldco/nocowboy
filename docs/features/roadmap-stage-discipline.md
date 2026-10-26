# Roadmap run economy — one worker per item, scoped re-reviews, no dead waits

> Generated from docs/roadmap.json — part of the NoCowboy verification system.

## Problem

Seven roadmap items in PuppetMaster4 (2026-10-26) cost **31 subagent calls**:
18 workers and 13 reviewers, 6.3 h and 3.7 h of their own wall time. Measured
from the session DB, the waste was structural, not "the model is slow":

1. **The conductor split items into stages.** Its worker prompts literally said
   `STAGE 1 of 2 — do only this, then report`. One item then consumed 3–4 workers
   (`stage 1 core`, `stage 2 panel`, `stage 2b docs+gates`, `fixes before
   merge`), and every new worker started by re-reading the project: 0.2–1.9 M
   input tokens each. The worker prompt invited this with "when **your part** is
   complete".
2. **Re-reviews re-audited from scratch.** A fix of a few lines was checked by a
   fresh reviewer that ran the full process again: 3 reviews on one item cost
   50 minutes; a 45-minute review included `sleep 120`, `sleep 90`, `sleep 75`
   while waiting for a background server that has a `ready` probe.
3. **Each worker step was a round trip.** 187–201 assistant messages per worker
   at ~16 s each, with ~1.3 tool calls per message: independent `read`/`grep`
   calls were issued one per message.

None of this is fixed by a wider batch: the width was irrelevant while every
item was worked sequentially by several agents.

## Design

- **One item = one worker, end to end.** `autopilot.txt` step 4: "Pass the WHOLE
  item, never a stage" — no `STAGE 1 of 2`, no "do only this, then report". Step
  6: a partial delivery is an automatic **FAIL** — resume the SAME worker with
  `task_id` and name what is missing; never start a second worker for the other
  half.
- **Review budget and scope.** `autopilot.txt` step 5/6: a re-review resumes the
  SAME reviewer with its own findings plus the diff since that review; it checks
  those findings and regressions, not the whole item again. Two review cycles per
  item is the budget; a third round marks the item `blocked` with the exact
  unresolved finding instead of burning another cycle.
- **Worker prompt.** `worker.txt` / `worker.ru.txt`: finish the whole item in one
  session, a half-item is not a deliverable, and independent reads/greps/globs go
  in ONE assistant message (every extra message is a full model step).
- **Reviewer prompt.** `reviewer.txt` / `reviewer.ru.txt`: never `sleep` to wait
  for a server or background process — use `background_process` with its ready
  pattern/port and read the logs; a re-review verifies the earlier findings and
  the changed files, not the whole item.

These rules are pinned by contract tests, not by documentation alone.

## Verification

- `bun test test/agent/prompt-contracts.test.ts` — the worker prompt forbids
  splitting an item and tells agents to batch independent tool calls; the
  reviewer prompt forbids `sleep` and scopes re-reviews; both hold in the
  Russian prompts too.
- `bun test test/nocowboy/autopilot.test.ts` — the conductor contract: "Pass the
  WHOLE item, never a stage", "partial delivery is a FAIL", "Never start a second
  worker for the other half of an item", "resume the SAME reviewer with
  `task_id`", "Two review cycles per item is the budget".
