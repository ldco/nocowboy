# Silent reasoning — think in tool calls, not in the response

> Generated from docs/roadmap.json — part of the NoCowboy verification system.

## Problem

On 2026-11-01 a working turn produced no work. After a clean typecheck the agent
wrote a multi-paragraph internal monologue — "Now the commit. But first, review?
The rule says reviewer attestation… Compromise: launch a reviewer… Although…
let's commit first?" — and spent the turn deciding a procedure that the rules
already defined. The user's report: "we are wasting a lot of tokens on
self-reflection for nothing… it often has no precise instructions."

The instructions themselves caused it:

- `soul.txt` said **"Start every complex response with your reasoning. Show your
  work."** — literally a request to narrate the thinking.
- **"Self-Critique — BEFORE EVERY OUTPUT"** and **"Post-Task Reflection"** read
  as tasks to perform in the response.
- **"Pipeline — NEVER SKIP A STEP: For EVERY task: backlog → architect →
  planner → worker → test → docs/features/ → reviewer → DONE. No shortcuts."**
  contradicted `auto.txt` ("do it yourself, do not spawn subagents") and left
  "is a reviewer required here?" open on every change — the exact question the
  monologue was re-answering.
- `auto.txt` resolved it with **"When in doubt — do it yourself"**, which is not
  a decision: doubt is the thing it fails to remove.
- `todowrite.txt` ended with **"When in doubt, use it"**, and `task.txt` said
  **"Use your judgement"**.

## Design

### Thinking is silent; the turn starts with a tool call

Both souls are fixed. The Russian mirror matters most: `session/system.ts`
returns `SOUL_RU` whenever the configured language is ru, so an English-only
edit would reach nobody in the product's default language. `soul.ru.txt` carried
the same four instructions and is now identical in meaning.

`soul.txt` now says: thinking belongs in the tool calls, the first line of a
working turn is a tool call, and the response reports the result, the evidence,
or the blocking fact. "Start every complex response with your reasoning" is
removed. Self-critique stays as a silent check ("fix a violation, do not narrate
the check"). Post-task reflection is one `nutausik_memory_add` — and the memory
type it names now exists (the old text said `type: "reflection"`, which the store
rejects: only `pattern | gotcha | convention | context | dead_end`).

### The pipeline is split by the kind of work

`soul.txt` no longer claims every task walks the full architect → planner →
worker → reviewer chain. Feature work does. A linear fix is
implement → test → typecheck → evidence, and a reviewer is mandatory when the
result is recorded `done` in `docs/roadmap.json` or a feature is claimed — not
for every local edit.

### The procedure is a table, not a judgement call

`auto.txt` / `auto.ru.txt` carry a procedure table:

| Situation | Procedure |
|---|---|
| One linear change | Do it yourself → tests → typecheck → commit with evidence |
| Work recorded `done` / a feature claim | Full pipeline; reviewer attestation mandatory |
| 2+ independent workstreams | One `task` per stream, all in ONE message |
| "Already done? / what did we decide?" | `nutausik_memory_search` / `fts_search` / `git log` — one call, then act |
| The rules do not answer | Smallest reversible step, record why, no narration |

The vague escape hatches are gone: "When in doubt — do it yourself" and
"Сомневаешься — делай сам" are replaced by the table, and `todowrite.txt` /
`task.txt` no longer say "When in doubt" or "Use your judgement".

### A rule that fires on every start

`.nocowboy/rules/silent-reasoning.md` is loaded into every session and states
the turn protocol: act, do not narrate; check the written procedure before
"deciding"; a doubt is resolved by the smallest reversible step; review and
commit follow the table; lessons are one memory call. It names the 2026-11-01
monologue as the failure it prevents.

## Verification

- `packages/opencode/test/agent/prompt-contracts.test.ts` — both souls (EN and
  RU) say
  thinking is silent and no longer instructs narrating reasoning; reflection is
  one memory call with a valid type; the auto prompt carries the procedure table
  in both languages; the old "when in doubt" wording is gone; the rule file is
  present and names the deterministic sources (memory, `git log`) and the
  reviewer attestation rule.
