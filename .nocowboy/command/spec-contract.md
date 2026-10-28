---
description: "Assemble a 5-part delegation spec contract (goal, constraints, AC, files to touch / NOT touch)"
mode: all
---
Assemble a context-independent delegation spec for the current task or the task the user names, and hand it to a subagent.

The five parts are mandatory. If a part genuinely has nothing, write the explicit word `none` — never drop the part.

## Goal
One sentence: what the delegate must build/fix.

## Constraints
Stack, versions, files/areas off-limits, style, performance, deadlines. `none` if truly none.

## Acceptance Criteria
Concrete, testable statements (each verifiable by a command or an observable).

## Files to touch
The files in scope.

## Files to NOT touch
The files that must remain untouched (prevents collateral edits).

Rules:
- Render with `renderSpecContract` (`src/nocowboy/spec/contract.ts`) so the shape is stable.
- `validateSpecContract(...)` must return an empty array — no empty part.
- Pass the rendered contract as the `task` tool prompt. The task tool warns (non-blocking) when a delegation arrives without a contract.
