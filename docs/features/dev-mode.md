# Developer mode — tool-call outcome statistics

## What

`NOCOWBOY_DEV_MODE` turns on local collection of one outcome tag per finished
model turn (assistant step):

- `clean` — the model emitted tool calls and every one parsed and executed.
- `loose` — tool calls parsed, but at least one failed to execute, was denied, or
  never produced a result before the step ended.
- `no-call` — the model produced text/reasoning only; it never attempted a tool call.
- `malformed` — the model attempted a tool call but the arguments could not be
  parsed: the AI SDK flags the `tool-call` as `invalid`, or the tool-input stream
  started and then ended without a parsed call.

Events go to an append-only JSONL stream; an aggregated `stats.json` is rewritten
atomically after every event. With the flag off neither collection nor file I/O
happens (the `/stats-dev` panel still reads files written earlier).

## Why

To measure where Chinese models (DeepSeek, Kimi, Qwen, GLM) actually break on
tool calling instead of guessing. The aggregate answers "what share of tool calls
succeed per model family, and what do the parse errors look like?" from real runs.

## Design

### Flag

`packages/opencode/src/effect/runtime-flags.ts` adds:

```ts
devMode: bool("NOCOWBOY_DEV_MODE"),
```

following the existing `NOCOWBOY_EXPERIMENTAL` pattern. The caller passes the flag
value to the collector; the collector itself performs zero I/O when `enabled` is
false.

### Collection point

`packages/opencode/src/session/processor.ts` observes the AI SDK `fullStream` and
keeps per-step evidence, reset on every `start-step` (so an Effect retry does not
double-count):

| Stream event | Evidence |
|---|---|
| `tool-input-start` | `starts += 1` — the model began emitting arguments |
| `tool-call` | records a parsed call; `invalid === true` marks a malformed call and captures the SDK error |
| `tool-result` | `results += 1` |
| `tool-error` | execution failure; for an invalid call it enriches the parse-error record instead |
| `tool-output-denied` | `denied += 1` |

At `finish-step` — and only when `flags.devMode` is true — the step is classified
and handed to `recordDevTurn()` synchronously via `Effect.sync`. No config lookup,
filesystem access, or clock read happens when the flag is off.

### Classification rules

Implemented by `classifyDevTurn()` in
`packages/opencode/src/nocowboy/session-metrics.ts`:

```
malformed  if invalidCalls > 0 or starts > calls
no-call    else if calls === 0
loose      else if failedCalls + denied > 0 or results < calls
clean      otherwise
```

Each rule is reachable from real stream data and covered by tests: `invalid` is
set by the AI SDK when `JSON.parse`/schema validation of tool arguments fails;
`starts > calls` covers an input stream that ends before a parsed call; a call
without a matching result covers interruption/denial.

### Model-family bucketing

`modelFamily({ providerID, modelID })` lower-cases `providerID/modelID` and maps
Chinese families first (the reason the feature exists), then common Western
families, falling back to `other`:

`deepseek`, `kimi` (`kimi|moonshot`), `qwen`, `glm` (`glm|zhipu|chatglm`),
`claude`, `gemini`, `gpt`, `llama`, `mistral`, `other`.

### File format and atomicity

Default directory: `<global data dir>/dev/` (`~/.local/share/nocowboy/dev/`).
A project may override it through config:

```json
{ "dev_mode": { "path": ".nocowboy/dev" } }
```

Relative paths resolve against the project directory.

- `events.jsonl` — one JSON object per line, appended per turn. A crash can only
  truncate the final line; every earlier line remains readable.
- `stats.json` — aggregate replaced atomically: write
  `stats.json.tmp-<pid>-<rand>`, then `rename`. A failed write or rename leaves the
  previous aggregate intact and removes the temp file. The aggregate stores
  `jsonlBytes`; if the JSONL size no longer matches (a write was interrupted), the
  next read recomputes the whole aggregate from the surviving JSONL lines.

Event shape:

```json
{
  "type": "turn",
  "time": 1700000000000,
  "sessionID": "ses_...",
  "providerID": "deepseek",
  "modelID": "deepseek-chat",
  "family": "deepseek",
  "outcome": "clean",
  "toolCalls": 2,
  "successfulToolCalls": 2,
  "failedToolCalls": 0,
  "parseErrors": [{ "tool": "bash", "error": "Invalid tool input: expected object" }]
}
```

`stats.json` holds totals, per-family aggregates (`turns`, `toolCalls`,
`successfulToolCalls`, `successRate`, outcome counts) and the 20 most recent parse
errors.

### UI

`/stats-dev` is a local TUI command registered in
`packages/opencode/src/cli/cmd/tui/app.tsx` (`slashName: "stats-dev"`). It opens
`StatsDevWidget`, which reads the aggregate (flag not required) and renders:

- collection state (flag on/off),
- turn count and outcome breakdown,
- successful tool-call share with a bar per model family,
- the most recent tool-parse errors.

`buildStatsDevView()` is a pure view-model function so the panel content is
tested without a terminal renderer.

## File layout

| File | Responsibility |
|---|---|
| `packages/nocowboy-telemetry/src/events.ts` | `DevModeOutcome`, `LlmCompletionOutcome`, `ToolUsedOutcome` |
| `packages/opencode/src/effect/runtime-flags.ts` | `NOCOWBOY_DEV_MODE` flag |
| `packages/opencode/src/config/config.ts` | optional `dev_mode.path` |
| `packages/opencode/src/session/processor.ts` | per-step evidence and classification trigger |
| `packages/opencode/src/nocowboy/session-metrics.ts` | classification, bucketing, JSONL append, atomic `stats.json`, view model |
| `packages/opencode/src/nocowboy/stats-dev-widget.tsx` | `/stats-dev` panel |
| `packages/opencode/src/cli/cmd/tui/app.tsx` | slash-command registration |
| `packages/opencode/test/nocowboy/dev-mode.test.ts` | focused tests |

## Verification

```text
$ bun run --cwd packages/nocowboy-telemetry typecheck
$ tsgo --noEmit

$ bun run --cwd packages/opencode typecheck
$ tsgo --noEmit

$ cd packages/opencode && bun run script/test-runner.ts nocowboy/dev-mode
Running 1 test files with concurrency 4
[1/1] PASS nocowboy/dev-mode.test.ts (1.2s)
1 files | 1 passed | 0 failed | 0 flaky | 1.2s
```

The tests assert: flag off creates no files; flag on appends JSONL and aggregates
`stats.json`; a failing rename/write leaves the previous aggregate intact and the
next read recovers from JSONL; a truncated final JSONL line is ignored; family
bucketing and malformed-error capture; the `/stats-dev` view model renders the
aggregates.
