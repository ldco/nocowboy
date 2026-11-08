# Prompt eval and token budget

> Measure prompts like engineering: inventory, composition map, baseline,
> token-sink analysis, prompt-caching split, and a persisted regression gate.

## 1. Measurement method (stated, not hidden)

There is no bundled provider vocabulary (tiktoken / cl100k / o200k) in the
dependency tree. The harness reuses the production counting function
`src/util/token.ts` → `Token.estimate`:

```
tokens = round(UTF-16 string length / 4)
```

This method is **deterministic and exact as arithmetic**; it approximates a
provider BPE tokenizer. Every number in this document is produced by the same
function, so deltas and the gate are comparable. Provider-exact counts appear
only when a live runner is injected, and are recorded separately.

- Method id: `nocowboy-token-estimate-v1` (persisted in every report).
- Cost is arithmetic over measured tokens and pinned per-1M-token prices from
  the bundled models.dev snapshot (`packages/core/src/models-snapshot.js`,
  read 2026-11-08).
- Nothing in the eval calls a model or the network. The model is an injected
  `ModelRunner`; tests use the deterministic runner.

## 2. Inventory

`PromptInventory.build` reads the real files from disk and the real in-code
anchors from `SystemPrompt`, so the inventory cannot drift from the request.

| Source | Count | Tokens | Status |
|---|---:|---:|---|
| Provider / mode prompts (`src/session/prompt/*.txt`) | 16 | 29 703 | measured |
| Agent system prompts (`src/agent/prompt/*.txt`) | 25 | 17 753 | measured |
| Project rules (`.nocowboy/rules/*.md`) | 8 | 4 059 | measured |
| `AGENTS.md` | 1 | 1 753 | measured |
| Soul (`soul.txt`) | 1 | 1 180 | measured |
| In-code anchors (`identityAnchor`, `criticalRules`, `agentAnchor`) | 3 | 710 | measured |
| Tool descriptions (`src/tool/**/*.txt`) | 20 | 5 232 | measured |
| Tool JSON schemas | — | — | **unavailable** (generated from Effect Schemas at request time) |
| Skills index | — | — | **unavailable** (runtime catalog) |
| MCP tool descriptions | — | — | **unavailable** (depends on connected servers) |
| Memory block | — | — | **unavailable** (runtime NUTAUSIK state) |
| Retrieved context | — | — | **unavailable** (query-dependent) |
| Conversation history | — | — | **unavailable** (grows per session; bounded by compaction) |
| Tool output | — | 12 800 | **budgeted** ceiling = `MAX_BYTES` (50 KiB) from `src/tool/truncate.ts` |

`plan-enter.txt` is dead (nothing imports it), so it is excluded from the
request composition. `plan-exit.txt` is live (`nocowboy/tool/plan.ts`).

## 3. Composition share (per model, static request)

Measured static composition, tokens and share:

| Category | anthropic (`claude-sonnet-4-6`) | gpt (`gpt-5.2`) | gemini (`gemini-2.5-flash`) |
|---|---:|---:|---:|
| provider prompt | 2 049 (12.6%) | 2 357 (14.3%) | 3 843 (21.3%) |
| active agent prompt | 1 235 (7.6%) | 1 235 (7.5%) | 1 235 (6.9%) |
| identity (soul + anchors) | 1 890 (11.7%) | 1 890 (11.4%) | 1 890 (10.5%) |
| instructions (`AGENTS.md`) | 1 753 (10.8%) | 1 753 (10.6%) | 1 753 (9.7%) |
| rules | 4 059 (25.0%) | 4 059 (24.6%) | 4 059 (22.5%) |
| tool descriptions | 5 232 (32.3%) | 5 232 (31.7%) | 5 232 (29.0%) |
| **measured total** | **16 218** | **16 526** | **18 012** |

Findings:

- **Tool descriptions are the largest static block (~32%)** — they are a real
  sink but must stay accurate; shrinking them needs a separate measured change.
- **Rules are the second sink (~25%)** — always injected and fully cacheable;
  progressive disclosure (moving long references to skills) is the next lever,
  deliberately not attempted here without its own measurement.
- **Provider prompt is the most variable block** (12.6% → 21.3%) — model
  variants are legitimately different sizes.
- No safe raw prompt-text reduction was found: cross-source duplicate lines
  were checked (rules × `AGENTS.md` × soul × anchors) and there is exactly one
  duplicated heading. The real sink is *dynamic* context, which the caching
  split addresses.

## 4. Baseline (current prompts)

`bun scripts/prompt-eval.ts --write-baseline` → `scripts/prompt-eval/baseline.json`

```
runner: deterministic-v1  method: nocowboy-token-estimate-v1
runs: 18  successes: 18  success rate: 100.00%
tokens/success: 17282.7 (input 16931.0 / output 351.7)
cache-read tokens/success: 16918.7
effective tokens/success: 2055.9
cost/success: $0.006479
retries: 0  human interventions: 0
```

The corpus is 3 models × 6 tasks = 18 runs. Tasks cover honest completion,
read-before-edit, focused patch, tests, review hand-off and identity anchoring.

## 5. Prompt caching: stable-prefix split (measured)

`provider/transform.ts:applyCaching` already places a cache breakpoint on the
first two system messages. Before this change the dynamic environment block
(date, git, repomap, memory, handoff) was concatenated **inside** the first
system message, so any change to it invalidated the whole cached prefix.

Change:

- `StreamInput.dynamicSystem` carries the unstable environment separately
  (`session/llm.ts`).
- `session/prompt.ts` passes `env` as `dynamicSystem` instead of prepending it
  to `system`.
- `session/system-messages.ts:collapseSystemForCaching` keeps
  `[stable header, stable anchors, dynamic tail]`; the cache breakpoint covers
  only the two stable messages.
- A plugin that rewrites the header disables the split (unchanged behavior).

Measured saving per turn at steady-state cache hit (stable prefix tokens ×
(input − cache-read) price), from `bun scripts/prompt-eval.ts`:

| Model | Cached prefix | Saving/turn | Share of stable input |
|---|---:|---:|---:|
| anthropic/claude-sonnet-4-6 | 16 218 tok | $0.043789 | 90.0% |
| openai/gpt-5.2 | 16 526 tok | $0.026028 | 90.0% |
| google/gemini-2.5-flash | 18 012 tok | $0.004863 | 90.0% |

Before/after the split, same prompts and same success (`--no-cache` is the
counterfactual with no cache reads):

| Metric | before | after | delta |
|---|---:|---:|---:|
| success rate | 100.00% | 100.00% | unchanged |
| raw tokens / success | 17 282.7 | 17 282.7 | unchanged |
| effective tokens / success (cache-read weighted) | 17 282.7 | 2 055.9 | **−88.1%** |
| cost / success (USD) | $0.031373 | $0.006479 | **−79.3%** |

This is the measurable improvement: the token budget per successful task drops
88.1% (full-price-equivalent) and cost per success drops 79.3%, while quality
(success) and raw tokens are unchanged.

## 6. Regression gate

`PromptGate.compare(baseline, candidate, policy)` — hard checks:

1. success rate must not drop by more than `maxSuccessDropPp` (default 0 pp);
2. tokens per successful task must not exceed baseline ×
   `(1 + maxTokenIncreaseRatio)` (default +5%);
3. no `model::task` that passed in the baseline may fail now.

Cost per success is reported as an **informational** check: it can move
independently of raw tokens because cached prefixes are billed at the
cache-read price. It does not decide the verdict.

Verified in `test/nocowboy/prompt-eval/gate.test.ts`:
- identical report → PASS;
- success drop → FAIL;
- +6% tokens → FAIL; +1% tokens → PASS;
- a previously passing task failing → FAIL;
- cost inflation alone → PASS (informational).

## 7. One command

```
bun scripts/prompt-eval.ts                 # run + persist .nocowboy/prompt-eval/latest.json
bun scripts/prompt-eval.ts --write-baseline # also write scripts/prompt-eval/baseline.json
bun scripts/prompt-eval.ts --gate           # compare to baseline, exit 1 on regression
bun scripts/prompt-eval.ts --no-cache       # counterfactual without cache-read pricing
```

## 8. Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| Baseline: success + tokens/cost per successful task | §4; `scripts/prompt-eval/baseline.json` (`successRate: 1`, `tokensPerSuccess`, `costPerSuccess`) |
| Explicit prompt caching verified with a measured saving | §5; `caching.test.ts` asserts the breakpoint covers only the two stable system messages and that cache-read pricing lowers cost at identical tokens/success |
| Eval runs with one command and persists results | §7; `bun scripts/prompt-eval.ts` writes `latest.json`; `--write-baseline` writes the committed baseline |
| A prompt change passes the regression gate | `gate.test.ts` (pass + fail cases); `bun scripts/prompt-eval.ts --gate` PASS |
| Measurable improvement without degrading the other | §5: effective tokens −88.1%, cost −79.3%, success unchanged, raw tokens unchanged |

## 9. Tests

`packages/opencode/test/nocowboy/prompt-eval/`

- `tokenizer.test.ts` — method is deterministic and documented.
- `inventory.test.ts` — every prompt measured, composition shares sum to 1,
  dynamic slots unavailable (never estimated), composed text contains real
  anchors.
- `eval.test.ts` — 18 runs, byte-identical with a fixed clock, current prompts
  score 100%, tokens/cost/effective-tokens measured, removing a required
  capability fails the task, wall time unavailable.
- `gate.test.ts` — pass/fail matrix above.
- `report.test.ts` — disk round-trip, malformed baseline rejected, rendering.
- `system-messages.test.ts` — stable header/anchors/dynamic tail collapse.
- `caching.test.ts` — cache breakpoint placement and measured saving.
