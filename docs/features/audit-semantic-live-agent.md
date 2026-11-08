# Live semantic audit agent

> Roadmap id: `audit-semantic-live-agent` — status is tracked in `docs/roadmap.json`.

## Description

`audit full --semantic` used to require `--semantic-output <file>`: production
never called a model, it merged a verdict file produced elsewhere. This stage
closes the loop. A production `SemanticAgent` runs the configured model over each
subsystem, feeds it the bounded `audit-context-engine` bundle through the slice
prompt, and turns the answer into validated hypothesis findings. The verdict file
stays as an offline override for tests and out-of-process runs.

The live pass is still a hypothesis generator. Every accepted claim passes
`validateSemanticClaim` and is stamped `detector: "semantic"`,
`confidence: "hypothesis"`; only the adversarial verifier may confirm it.

## Flow

1. `runFull` resolves `audit.semantic` from the project config (or uses the
   injected settings/transport in tests).
2. `createLiveSemanticAgent` wraps a `SemanticTransport` with a real per-call
   timeout, bounded retries and a cumulative USD ceiling.
3. `runSemanticAudit` walks each subsystem. The existing pipeline builds the
   graph slice plus the redacted context bundle, renders the language-aware
   prompt, and calls `agent.analyze`.
4. `runSemanticSubsystem` validates every claim. A transport failure, timeout,
   empty answer or malformed JSON becomes `unchecked` with a reason — never
   `clean`.
5. The report records cumulative `costUsd`, `usage.tokens`, wall-clock
   `elapsedMs`, call count and the `provider/model` that answered.

The real transport (`createLiveSemanticTransport`) runs one tool-less completion
inside the project instance, resolves the configured model through the provider
service, and prices the response with `Session.getUsage`. Tests never reach it:
they inject a `SemanticTransport`.

## Config (`nocowboy.json`)

```json
{
  "audit": {
    "semantic": {
      "model": "moonshotai/kimi-k3",
      "agent": "reviewer",
      "timeout_ms": 180000,
      "retries": 1,
      "max_cost_usd": 2.0,
      "max_tokens": 200000,
      "max_symbols": 200,
      "max_edges": 200
    }
  }
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `model` | project configured model | `provider/model` used for the pass. |
| `agent` | `reviewer` | Agent whose model/options back the completion. |
| `timeout_ms` | `180000` | Hard per-subsystem deadline, capped at `900000`. A call is never unbounded. |
| `retries` | `1` | Retries after a failed attempt, capped at `10`. |
| `max_cost_usd` | unbounded | Cumulative spend ceiling. Once reached, remaining subsystems are `unchecked`, never silently clean. |
| `max_tokens` | unbounded | Cumulative token ceiling. Once reached, remaining subsystems are `unchecked`, never silently clean. |
| `max_symbols` / `max_edges` | slice defaults | Semantic slice caps. |

Invalid values (a zero/negative timeout, negative retries or budget) fail the
command with `invalid audit.semantic configuration`; nothing is silently clamped.

## Override semantics

- `--semantic` alone: live model run.
- `--semantic --semantic-output <file>`: the verdict file wins; no model call is
  made. This is the offline/test override and is unchanged from before.

## Failure semantics

| Condition | Result |
| --- | --- |
| Transport throws or the provider is unavailable | subsystem `unchecked`, reason `agent-error: ...`; the run continues. |
| Timeout after the last retry | subsystem `unchecked`, reason mentions `timed out`. |
| Empty / non-JSON / wrong-shape answer | subsystem `unchecked`, reason `invalid-agent-output: ...`. |
| Valid `[]` / `{ "findings": [] }` | subsystem `clean` (a completed run with no claim). |
| Claim missing evidence, `file:line`, repro or `hypothesis` confidence | rejected with every problem; never a finding. |
| Cost or token budget exhausted | remaining subsystems `unchecked` with a budget reason. |

## Modules

| File | Responsibility |
| --- | --- |
| `packages/opencode/src/nocowboy/audit/semantic/live.ts` | `audit.semantic` parsing/validation, transport seam, timeout/retry/budget agent, JSON extraction, the real provider transport. |
| `packages/opencode/src/nocowboy/audit/semantic/runner.ts` | Adds `usage()` and `elapsedMs`; unchanged claim contract. |
| `packages/opencode/src/nocowboy/audit/semantic/pipeline.ts` | Records `costUsd`, `elapsedMs`, `usage` and the run footer in the report. |
| `packages/opencode/src/cli/cmd/audit.ts` | Drops the `--semantic-output` requirement, loads `audit.semantic`, builds the live agent, keeps the file override. |
| `packages/opencode/src/config/config.ts` | Declares the `audit.semantic` schema. |

## Evidence

- `cd packages/opencode && bun run typecheck` — green.
- `cd packages/opencode && bun run script/test-runner.ts nocowboy/audit` — 59 files, 59 passed, 0 failed, 0 flaky.
- `bun scripts/audit-baseline-guard.ts` — OK.

## Acceptance criteria coverage

| AC | Test |
| --- | --- |
| `audit full --semantic` works without `--semantic-output` and creates hypothesis findings | `workflow/cli.test.ts` — "full --semantic runs the configured model without --semantic-output" drives `runFull` with a fake transport and asserts a `detector: "semantic"`, `confidence: "hypothesis"` finding. |
| Invalid/empty answer → `unchecked`, not `clean`; an agent error does not crash the run | `semantic/live.test.ts` — empty, malformed and wrong-shape answers; the pipeline test pairs a good and a failing subsystem and asserts one finding plus one unchecked zone. |
| Cost/time recorded in the report | `semantic/live.test.ts` — asserts `costUsd`, `elapsedMs`, `usage.model` and the `semantic run:` footer. |
| Fake agent produces findings; timeout yields unchecked | `semantic/live.test.ts` — fake transport findings; a hanging transport with `timeout_ms: 20` yields `unchecked` (plus a typed `SemanticTimeoutError` unit check and a `SemanticTokenBudgetError` budget check). |
