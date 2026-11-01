# Architect offers options

> Status: implemented · Version: v1.8.7 · Roadmap item: `architect-offers-options`

## What

When a discussion with the architect has matured, the architect does not act on
the next step itself. It ends the turn with exactly **three** context-specific
options rendered by the existing `suggest` tool. One typical option is "record a
ticket in `docs/backlog`"; the other two follow the conversation. Only the user's
choice authorizes the action.

## Why

The architect used to answer and then either stop or take the next step on its
own — write an ADR, route to the worker, or forget the outcome entirely. The
decision belonged to the user, but the hand-off was implicit and the next step
was invisible. A fixed three-option closing makes the next step a deliberate
choice, keeps the architect read-only until that choice, and gives the backlog a
first-class entry point from the design stage.

## Design

### Prompt rule (`agent/prompt/architect.txt`, `architect.ru.txt`)

A new section "Close a discussion with exactly three options" tells the agent:

- end the turn with **one** `suggest` call carrying exactly three actions —
  never one, never four;
- the set must follow the conversation, not a template. Typical sets: decision
  matured → "record a ticket in docs/backlog" / "write an ADR" / "route to
  worker"; question still open → "go deeper" / "show alternatives" / "check the
  code";
- act only after the user accepts: a chosen "record a ticket" writes
  `docs/backlog/<name>.md` in the backlog format (H1 heading + body);
- a dismissed or ignored suggestion writes **nothing** to `docs/backlog/` and
  performs nothing.

Both language variants carry the rule, so a `lang: "ru"` install behaves the
same.

### Permissions (`nocowboy/agent/index.ts`)

The architect's `edit` ruleset gains `docs/backlog/*.md` next to
`docs/adr/*.md` and `docs/architecture/*.md`. Everything outside `docs/` stays
`deny`; the ticket path is writable, the implementation tree is not.

### `suggest` limit (`nocowboy/suggestion/`)

The tool schema previously capped `actions` at 2, so "exactly three" was
physically impossible. `tool.ts`, the Zod models and the Effect `RequestSchema`
in `index.ts` now allow 1–3. `tool.txt` describes the tool as a general "choose
the next step" picker and states the architect's three-option contract; the
review guidance is preserved.

## Files

| File | Purpose |
|------|---------|
| `packages/opencode/src/agent/prompt/architect.txt` | Three-option closing rule, backlog format, no-action-without-choice |
| `packages/opencode/src/agent/prompt/architect.ru.txt` | Same rule for `lang: "ru"` |
| `packages/opencode/src/nocowboy/agent/index.ts` | Architect `edit` allows `docs/backlog/*.md` |
| `packages/opencode/src/nocowboy/suggestion/tool.ts` | `suggest` accepts up to 3 actions |
| `packages/opencode/src/nocowboy/suggestion/index.ts` | Zod + Effect schema cap raised to 3 |
| `packages/opencode/src/nocowboy/suggestion/tool.txt` | Model-facing description of the picker |
| `packages/opencode/test/nocowboy/architect-offers-options.test.ts` | Tests for all four acceptance criteria |

## Testing

| Test file | What it covers |
|-----------|---------------|
| `test/nocowboy/architect-offers-options.test.ts` | Real architect prompt (EN + RU) contains the three-option/`suggest`/no-direct-action rules; architect `edit` allows `docs/backlog/*.md` and denies `src/`; `suggest` schema accepts 3 and rejects 4; runtime picker carries exactly three actions; a dismissed picker returns no action instruction |

The test loads the agent through `Agent.Service.get("architect")` and the tool
through `Tool.init(SuggestTool)`, so it asserts the shipped definitions rather
than copies of their text.

## Verification

Run from `packages/opencode`:

```
$ bun test test/nocowboy/architect-offers-options.test.ts
 6 pass
 0 fail
 35 expect() calls
Ran 6 tests across 1 file. [3.56s]
```

Related suites (the 2 → 3 limit and the reworded description):

```
$ bun test test/nocowboy/suggestion test/nocowboy/agent-readonly.test.ts \
    test/tool/suggest.test.ts test/tool/parameters.test.ts \
    test/suggestion/suggestion.test.ts test/nocowboy/prompt-dismiss-contract.test.ts
 92 pass
 0 fail
 16 snapshots, 163 expect() calls
Ran 92 tests across 8 files. [4.15s]
```

Typecheck:

```
$ bun run --cwd packages/opencode typecheck
$ tsgo --noEmit
```

(no errors printed)

Mutation check — the tests fail when the behaviour is removed:

- the schema cap reverted from 3 to 2 → 3 of 6 tests fail;
- the `exactly three` / `Do not act on the proposed step` lines removed from
  `tool.txt` → the schema test fails;
- the prompt section removed from `architect.txt` → the English prompt test
  fails.
