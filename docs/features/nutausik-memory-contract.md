# NUTAUSIK memory contract — observable degradation, non-certifiable silence

**Roadmap item:** `nutausik-memory-contract` (1.27.0)
**Status:** implemented
**Decision:** ADR-004, addendum *Certification when the memory server is unavailable*

## Problem

NUTAUSIK is an optional, separate process (ADR-004). When it is down the harness
keeps working — that soft degradation is deliberate and stays. Two failures made
it dishonest:

1. The system prompt never said the memory endpoint was unavailable. The agent
   worked without memory, handoff and coherence context and could not know it.
2. QG-0/QG-2 certification lives on the server. With the server down no gate ran,
   yet a task could still be reported as completed — "the gate did not run" was
   read as "the gate passed". `complete_task` also printed a success line after an
   HTTP failure from NUTAUSIK.

## What changed

### 1. The status is observable in the prompt

`memoryStatus()` (`available | degraded | unavailable`) is rendered into the
system prompt by `Certification.promptBlock`:

- `available` returns **nothing** — a run whose gates did run keeps the exact
  prompt it had before this change.
- `degraded` and `unavailable` add a `<memory_status>` block. The `unavailable`
  block states that no gate ran and that `done` is blocked.

`refreshMemoryStatus()` probes on a 15 s throttle (1.5 s timeout), including on
the cached-prompt path: a cached prompt never reports a stale `available` after
the server died.

### 2. `done` is not certifiable without a gate

`Certification.decide({ memoryStatus, acVerified, evidence })` is the single
decision point, enforced by `complete_task` (the only non-blocked completion
path):

| status | ac_verified | recorded evidence | outcome |
|---|---|---|---|
| available | — | — | allowed, state `gates` (unchanged) |
| degraded | — | — | allowed, state `degraded` (soft degradation preserved) |
| unavailable | false | — | **blocked** |
| unavailable | true | false | **blocked** |
| unavailable | true | true | allowed, state `manual` (unchecked) |

Recorded evidence is either an AC evidence log the server already holds
(`nutausik_ac_evidence_list`) or the `evidence` argument supplied to
`complete_task`, which is written through `nutausik_ac_evidence_log` when the
server is reachable. A failed forward to `nutausik_task_done` is reported as
"not recorded" — never as a completed task.


The server enforces the same decision rather than trusting the client:
`nutausik_task_done` accepts the observed `memory_status` and refuses
`unavailable` without `ac_verified`, refuses an override with no recorded
`AC Evidence:` log, and records the allowed override as `certification_state: manual`. The
refusal reasons live in `packages/nutausik/src/gates/defaults.ts` next to the QG gates.

### 3. The MCP memory schemas are an explicit contract

`packages/nutausik/src/mcp/contract.ts` declares `MEMORY_TOOL_CONTRACT`,
`CERTIFICATION_TOOL_CONTRACT` and `HARNESS_CLIENT_CALLS`. They pin tool names,
required arguments, accepted properties and the memory-type enum;
`nutausik_memory_add` reads the enum from the contract. The unit test fails if a
served tool drifts from the declaration or the harness client sends an argument
the server does not declare.

## Process boundary

Unchanged. No embed, no in-process server; all traffic still goes through
`MemoryAdapter` over MCP. Soft degradation is intact: a live or degraded server
completes exactly as before.

## Files

- `packages/opencode/src/nocowboy/certification.ts` — decision + prompt block
- `packages/opencode/src/nocowboy/memory-adapter.ts` — `gatesRunnable`
- `packages/opencode/src/nocowboy/nutausik-client.ts` — status refresh, evidence read
- `packages/opencode/src/session/system.ts` — status rendered into the prompt
- `packages/opencode/src/tool/complete_task.ts` — certification gate
- `packages/nutausik/src/mcp/contract.ts` — memory/certification schema contract
- `packages/nutausik/src/mcp/tools.ts` — enum sourced from the contract

## Verification

```
cd packages/opencode && bun run test test/nocowboy/nutausik-certification.test.ts
cd packages/nutausik && bun run test tests/unit/certification-contract.test.ts
cd packages/nutausik && bun run typecheck
cd packages/opencode && bun run typecheck
```
