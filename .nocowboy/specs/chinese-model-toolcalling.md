---
feature_id: "chinese-model-toolcalling"
status: "implemented"
version: "v1.9.0"
---

# Spec: Tool-calling reliability on Chinese model families

## Feature
- **ID:** `chinese-model-toolcalling`
- **Description:** Family-aware tool-call normalization for DeepSeek / Kimi-Moonshot /
  Qwen / GLM, a bounded self-correct loop for malformed calls, and a deterministic
  offline eval suite plus an opt-in live dogfood run.
- **Acceptance criteria:** `docs/roadmap.json` → `chinese-model-toolcalling`

## Goal
A tool call printed inside `content` (JSON or XML) must become a real tool call; a
call that cannot be parsed must be re-prompted or logged with an explicit reason.
No silent drop may end a turn.

## Files to change

| File | Change |
|------|--------|
| `packages/opencode/src/nocowboy/model-family.ts` | New dependency-free family detector, shared by metrics and the normalizer |
| `packages/opencode/src/nocowboy/session-metrics.ts` | Re-export `modelFamily` from the new leaf module |
| `packages/opencode/src/session/malformed-toolcall.ts` | New leaf error/shape used by provider + retry + processor |
| `packages/opencode/src/session/toolcall-recovery.ts` | New classifier, correction prompt/builder, per-session budget |
| `packages/opencode/src/provider/chinese-toolcall.ts` | New family layer: family detection, system hints, DeepSeek v4 flags, content JSON/XML parser, stream normalizer |
| `packages/opencode/src/provider/transform.ts` | Family thinking flags + `toolCallSystemHint` / `toolCallFamily` exports |
| `packages/opencode/src/session/llm.ts` | Append the family system hint; wrap the provider stream with the normalizer for Kimi/Qwen/GLM; log unrepaired calls |
| `packages/opencode/src/session/retry.ts` | `MALFORMED_TOOL_CALL_REASON`, `malformedToolCall()` factory, recognized by `retryable()` |
| `packages/opencode/src/session/processor.ts` | Detect malformed steps, inject a corrective synthetic user message, bounded; explicit error when exhausted |

## Implementation steps
1. Move family detection to a leaf module (`model-family.ts`) and re-export it.
2. Add the malformed-tool-call shape/error leaf (`malformed-toolcall.ts`).
3. Implement the content parser and stream normalizer (`chinese-toolcall.ts`).
4. Wire family hints/thinking flags in `transform.ts` and the stream middleware in `llm.ts`.
5. Add the retryable reason to `retry.ts`.
6. Add detection + self-correct to `processor.ts` with a per-session budget.
7. Cover every path with offline tests; add the opt-in live dogfood.

## Edge cases
- Reasoning content containing a JSON call must never execute (only `text-delta` is scanned).
- A native tool call in the same text block wins over a content-parsed call.
- Unknown tool names and truncated JSON/XML are malformed, not silently dropped.
- After two corrections the turn fails with an explicit retryable reason.
- A healthy step resets the correction budget.
- Non-Chinese models keep a byte-identical system prompt and receive no new options.

## Tests

| Test file | What it tests |
|-----------|---------------|
| `packages/opencode/test/provider/chinese-toolcall.test.ts` | Family detection, hints, v4 flags, JSON/XML parsing, streaming, reasoning isolation, transform integration |
| `packages/opencode/test/session/toolcall-recovery.test.ts` | Classification, correction message, budget, retry reason |
| `packages/opencode/test/nocowboy/session-processor-malformed-toolcall.test.ts` | Processor self-correct: two corrections then explicit failure; normalizer error path |
| `packages/opencode/test/provider/chinese-toolcalling-live.test.ts` | Live dogfood (skipped unless `NOCOWBOY_CHINESE_DOGFOOD=1`) |

## Checklist (code agent)
- [x] Family layer implemented
- [x] Self-correct loop implemented
- [x] Offline tests pass (no network, no key)
- [x] Live dogfood opt-in only
- [x] Typecheck clean
- [ ] Overseer attestation: PENDING
