# Tool-calling reliability on Chinese model families

## What

The engine inherits an OpenCode lineage tuned for Claude/GPT-class models. On
DeepSeek, Kimi/Moonshot, Qwen and GLM a tool call is sometimes not where the AI
SDK expects it: it is printed inside `content` as JSON/XML, its arguments are
truncated, or the provider reports `finish_reason: tool_calls` while the stream
carried no call at all. The first two ended the turn with a **silent** no-op; the
last was silently downgraded to `stop`.

This feature adds three layers:

1. **Family normalization** (`provider/chinese-toolcall.ts`)
   - `familyOf(model)` detects the family from provider + model ids.
   - `systemHintForModel(model)` appends one wire-format rule to the system
     prompt for every Chinese family (including "never put a tool call in
     `reasoning_content`" for DeepSeek).
   - `v4FlagsFor(model)` enables thinking for DeepSeek v4 ids only.
   - `normalizeContentToolCalls(text)` parses a call printed as JSON
     (`{"name":…,"arguments":…}`, `{"tool_calls":[…]}`), a fenced `json` block, or
     XML (`<tool_call>`, `<tool_calls>`, `<function name=…>`, `<parameter>`).
   - `normalizeStream(...)` implements the same parser as an AI SDK v3
     `wrapStream` middleware: recovered calls are emitted as strict
     `tool-input-start` / `tool-input-delta` / `tool-input-end` / `tool-call`
     parts. Text before the marker still streams; the candidate marker is held
     until it closes. A native call in the same block always wins.
   - Reasoning is never scanned. `reasoning-delta` parts pass through untouched,
     so a call hallucinated inside `reasoning_content` cannot execute.

2. **Thinking flags** (`provider/transform.ts`)
   - DeepSeek v4: `thinking: { type: "enabled" }` when the model declares
     reasoning support.
   - Qwen on DashScope/Alibaba-compatible: `enable_thinking: true`.
   - GLM on zai/zhipu/bigmodel: `thinking: { type: "enabled", clear_thinking: false }`.
   - Non-Chinese models receive no new options.

3. **Self-correct loop** (`session/toolcall-recovery.ts`, `session/processor.ts`,
   `session/retry.ts`)
   - The processor classifies a finished step: `invalid-arguments`,
     `unparsed-stream`, `empty-tool-calls`, or an explicit `content-tool-call`
     error from the normalizer.
   - A malformed step persists a synthetic corrective user message ("return the
     tool call in the correct format…") and the loop re-enters, so the model sees
     its own failure. Budget: two corrections per session, tracked in memory.
   - On the third failure the turn closes with a retryable `APIError` whose
     message is `Malformed tool call — asking the model to correct its format …`
     and `log.error("malformed tool call: correction budget exhausted", …)`.
     There is no silent path.
   - `SessionRetry.MALFORMED_TOOL_CALL_REASON` and
     `SessionRetry.malformedToolCall()` make the failure a first-class retry
     reason (`retryable()` also recognizes a serialized error).

## Why

The roadmap measures per-family tool-calling reliability in developer mode; this
is the fix half. Chinese providers are the primary audience, and a silently
dropped tool call looks like a "lazy model" when it is an engine parsing gap.

## Design notes

- Family detection moved to `nocowboy/model-family.ts` (dependency-free) and is
  re-exported from `session-metrics.ts`. The provider transform space imports it,
  so it cannot pull SQLite/fs/Global into the hot path.
- The malformed error shape lives in `session/malformed-toolcall.ts`, a leaf
  module. Both `provider/chinese-toolcall.ts` and `session/retry.ts` import it
  without creating a provider → session → provider import cycle.
- Content fallback is enabled only for Kimi, Qwen and GLM. DeepSeek emits strict
  `tool_calls`; its text stream is left untouched (reasoning separation is done
  by the OpenAI-compatible SDK, and our tests pin that reasoning is never scanned).
- The correction budget is per session because a correction creates a new
  assistant message; a per-message counter would reset on every loop iteration.

## Tests

| Test file | Coverage |
|-----------|----------|
| `test/provider/chinese-toolcall.test.ts` | family detection, system hints, v4 flags, JSON/XML/fenced parsing, unknown tool, truncated JSON, streaming + backpressure wrapper, reasoning isolation, native-call precedence, transform integration |
| `test/session/toolcall-recovery.test.ts` | classification, correction prompt/message, budget, retry reason |
| `test/nocowboy/session-processor-malformed-toolcall.test.ts` | two corrections → `continue`, third → `stop` with explicit error; normalizer `error` part recovers |
| `test/provider/chinese-toolcalling-live.test.ts` | live read→write→bash→multitool dogfood; skipped unless `NOCOWBOY_CHINESE_DOGFOOD=1` |

The offline suite has no network calls, no API key and no clock dependence.

## Running

```bash
cd packages/opencode
bun test test/provider/chinese-toolcall.test.ts \
         test/session/toolcall-recovery.test.ts \
         test/nocowboy/session-processor-malformed-toolcall.test.ts
bun run typecheck
```

Live dogfood (opt-in, never CI):

```bash
NOCOWBOY_CHINESE_DOGFOOD=1 \
NOCOWBOY_DOGFOOD_BASE_URL=https://api.moonshot.cn/v1 \
NOCOWBOY_DOGFOOD_API_KEY=... \
NOCOWBOY_DOGFOOD_MODEL=kimi-k2 \
NOCOWBOY_DOGFOOD_FAMILY=kimi \
bun test test/provider/chinese-toolcalling-live.test.ts
```

## Residual risk

- The parser supports the JSON/XML shapes documented in
  `chinese-toolcall.ts`; an unknown provider-specific template is reported as
  malformed (re-prompted), not guessed.
- Text blocks on Kimi/Qwen/GLM are held only from the first candidate marker;
  ordinary prose still streams. A call marker at the very start of a very long
  answer delays that block's first text delta until the marker closes.
- The v4 thinking flag is applied only to ids that match a `v4` pattern; if a
  provider names v4 differently, no flag is sent (safe default).
