# ADR-022: The pipeline routes by stage — a role hands to the next stage directly

**Status:** Accepted (supersedes the "only auto routes" decision of ADR-020)
**Date:** 2026-11-13
**Related:** `docs/adr/020-agent-switch-vs-spawn.md`, `src/session/router.ts`,
`src/session/prompt.ts`, `.nocowboy/rules/review-loop-until-approved.md`

## Context

Every hop paid a full-context LLM call for `auto`, whose turn is pure routing:
the cycle `auto → architect → auto → planner → auto → worker → auto → reviewer →
auto` spent three dispatcher turns per feature. Worse, the pipeline depended on
the model remembering to emit `#route:`; a forgotten directive stopped the chain.
The hub nudge was silent, preemptible by the next user message, and reported a
forgotten directive as a green "Run complete".

## Decision

The next role is derived from the stage, not from text. A routed role that ends
without a directive advances to its stage default; the `#route:` directive is an
override. `auto` remains only at the entry (user → first role) and the exit
(reviewer → auto: commit, status, next).

- `pipelineDefault`: architect → planner, planner → worker, worker → reviewer,
  reviewer → auto. The default always lands in a spec or a verifier, never in a
  worker starting fresh work, so a forgotten directive costs one bounded review,
  not lost or wrong work.
- A transition matrix validates explicit directives; an illegal transition is
  dropped with a visible toast and falls back to the stage default.
- `#route: none` closes from any role; `#route: auto` escalates to the hub.
- The loop is still bounded: `MAX_ROUTE_HOPS = 8` and a pair-repetition guard
  (the same ordered pair three times in a row, or a two-role ping-pong) stop
  visibly. This is what makes removing `auto` from the middle safe: the
  2026-11-12 worker→reviewer→worker loop is now a data constraint, not a policy
  in the hub's prompt.

## Consequences

- Three full-context dispatcher turns per feature are removed; auto keeps the
  entry and exit turns where policy decisions actually happen.
- The hub nudge shrinks to the exit auto only; a non-hub role can no longer stop
  the chain by forgetting a directive.
- The switch-vs-spawn distinction (ADR-020) is unchanged; only its "only auto
  routes" clause is superseded.
- Role prompts and the rule files stop saying "return to auto": a role hands to
  the next stage or relies on the default.

## Verification

- `test/nocowboy/session-router.test.ts` — the matrix (defaults, illegal
  override → fallback, non-pipeline freedom), the pair-repetition guard.
- `test/session/prompt-routing-fence.test.ts -t handoff` — roles advance by stage, reviewer →
  auto; no `no-directive` stop for a pipeline role without a directive.
