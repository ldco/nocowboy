# ADR-020: Agent switching and subagent spawning are two different transports

**Status:** Accepted
**Date:** 2026-11-13
**Author:** NoCowboy Architect
**Related:** `packages/opencode/src/session/router.ts`,
`packages/opencode/src/session/prompt.ts`,
`packages/opencode/src/nocowboy/agent/index.ts`,
`packages/opencode/src/nocowboy/session/prompt.ts`,
`.nocowboy/rules/review-loop-until-approved.md`,
`.nocowboy/rules/subagent-discipline.md`

## Context

NoCowboy has two ways to hand work to another agent, and they were being used
interchangeably in conversation: a `#route` hop in the same session and a `task`
subagent. They are not interchangeable. A hop keeps the conversation and
switches the role that owns the turn; a subagent gets a fresh context and only
what the caller wrote down. Treating one as the other loses either context (a
subagent that never saw the design) or ownership (a chain of roles driving each
other with no dispatcher). The agent `mode` already encoded the distinction but
it was only enforced in code, not stated as a contract.

## Decision

### The dispatcher never works

`auto` is a router, not a worker. It does not think about the project, does not
write files and does not do a task itself. It reads the result of the previous
turn and names the next role, or closes the chain. This is enforced, not
advisory: `auto` carries `edit: {"*": "deny"}` as its last permission rule
(`packages/opencode/src/nocowboy/agent/index.ts`) and `mode: "primary"`, so it is
never spawnable as a subagent.

Routing target selection, in the order the dispatcher applies it:

| Situation | Next role |
|---|---|
| Needs design, ADRs, trade-offs, NFR | `architect` |
| Design approved and needs a spec + acceptance criteria | `planner` |
| Design clear, no plan needed, or plan ready | `worker` |
| Work finished and must be verified against AC | `reviewer` |
| Not a programming question (conversation, ideas) | `nocowboy` |
| Nothing left to do | close the chain (`#route: none` or prose) |

### Switch, do not spawn, for the pipeline

A hop (`#route: <role>` or a structured `handoff`) runs the same turn under
another role in the same session, with the shared conversation as context. It is
the transport for the pipeline `auto → architect → (planner) → worker →
reviewer → auto`.

Rules:

- **Superseded by ADR-022:** a role hands to the next stage directly, and a
  forgotten directive advances to the stage default. `auto` routes only at the
  entry and the exit. The loop is bounded by the transition matrix and the pair
  guard, not by routing every hop through the hub
  (`.nocowboy/rules/review-loop-until-approved.md`).
- A hop is a continuation of the current turn (`loop({ agentOverride, routedTask })`),
  not a queued prompt and not a new user message.
- A target is valid only if it is user-facing: `mode !== "subagent"`, not
  `hidden`, and not the current role. Anything else is dropped with a reason,
  never silently (`classifyHandoffTarget` in `session/router.ts`).
- A routed role runs under its OWN permission, not the previous role's. The
  session permission toggle is a mirror of the last user-selected role and is
  stale on a hop, so `guardPermissions` must let `agent.permission` win
  (`nocowboy/session/prompt.ts`). See the regression tests in
  `test/nocowboy/contracts/02-agent-mutation.contract.test.ts` and
  `test/nocowboy/session-prompt-permission-refresh.test.ts`.

### Spawn only for parallelism or isolation

A subagent (`task` tool) is a separate run with its own context. It does not see
this conversation, so the caller must pass a complete contract: goal,
constraints, acceptance criteria, files to touch, files to NOT touch
(`.nocowboy/rules/subagent-discipline.md`).

Use it when:

- two or more flows genuinely run in parallel, one `task` per flow; or
- the output must be isolated (e.g. a reviewer on a different model must not be
  primed by the author's reasoning).

Do not use it for a single linear step, for reading code, or for work the
current role can do with the same tools.

### Mode is the frozen contract

| `mode` | Can take over a session (hop) | Can be spawned (`task`) |
|---|---|---|
| `primary` | yes, via TUI selection | no |
| `all` | yes | yes |
| `subagent` | no | yes |
| hidden | no | no |

Current membership: `primary` = `auto` (plus internal `compaction`/`title`/`summary`);
`all` = `architect`, `planner`, `worker`, `reviewer`, `nocowboy`;
`subagent` = `general`, `explore`, `scout`. The `task` tool lists
`mode !== "primary"` (`packages/opencode/src/nocowboy/agent/index.ts`).

## Consequences

- The pipeline is always a chain of hops owned by `auto`; a subagent is an
  explicit, contract-carrying exception.
- A routed role always executes with its own tools and permissions. A read-only
  ceiling (architect/planner/reviewer) comes from that role's own
  `agent.permission`, never from a stale session toggle.
- Adding a role means choosing its `mode`, which simultaneously decides whether
  it can be routed to and whether it can be spawned.
