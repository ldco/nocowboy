---
feature_id: "idle-compaction"
status: "done"
---

# Spec: Idle compaction — свёртка простаивающего длинного контекста

## Feature
- **ID:** `idle-compaction`
- **Description:** A long (200K+) conversation left idle is compacted into a
  summary; the next message uses summary + retained tail instead of re-sending
  the full history after the prompt cache expires.

## Technical context

Existing compaction (`src/session/compaction.ts`) is triggered by overflow
(`isOverflow`), by the prompt loop at turn boundaries, or manually. Idle is a new
trigger. The activity heartbeat (`src/nocowboy/session/activity.ts`) already
answers "how long has this session been idle" and is shared by watchdogs, so the
trigger reuses it via `waitUntilIdle` instead of introducing another timer. The
token window is resolved by the same helper the auto trigger uses, with an
explicit split between a main session and a subagent.

## Files changed

| File | Change |
|------|--------|
| `src/nocowboy/session/idle-compaction.ts` | New pure module: settings, window (main/subagent + parent clamp), decide (unknown-context guard), alreadyCompacted, latestTokens, promptCacheExpired. |
| `src/session/compaction.ts` | `idle()` tick, in-flight gate, parent window resolution, idle marker creation + summary generation. |
| `src/session/prompt.ts` | `watchIdle()` armed after each turn; join an in-flight idle compaction instead of double-compacting. |
| `src/config/config.ts` | `compaction.idle` schema. |
| `src/session/message-v2.ts` | `CompactionPart.idle` marker. |
| `test/nocowboy/idle-compaction.test.ts` | Pure + integration tests (injected `now`). |
| `docs/features/idle-compaction.md` | Feature documentation. |

## Behavior

1. After a turn, the prompt loop arms one idle watcher per session.
2. The watcher waits until the activity heartbeat reports `idle_ms` of silence.
3. The tick resolves the model window: undefined for `limit.context === 0`;
   for a subagent `min(own window, parent window)`.
4. If tokens (latest finished assistant) are above the window and the history
   is not already summarized, a compaction marker (`idle: true`) is created and
   a summary is generated.
5. `filterCompacted` makes the next turn send marker + summary + retained tail.

## Edge cases

- Unknown context limit → skip (`unknown-context`), never compact, test proves
  two consecutive ticks do nothing.
- Already summarized / pending marker → skip.
- Subagent threshold above the parent's → clamped down; below → used as-is.
- A user message arriving during an idle compaction joins the in-flight summary
  instead of racing a second one.
- `compaction.auto: false` or `enabled: false` or `idle_ms: 0` → disabled.

## Tests

| Test file | What it tests |
|-----------|---------------|
| `test/nocowboy/idle-compaction.test.ts` | Window split + parent clamp both directions; decide guards; settings/cache expiry; idle 200K+ compaction and next-turn summary; unknown-context no-loop; subagent lower/raise integration. |

## Checklist
- [x] Trigger implemented in pure module + service tick
- [x] Summary used on next message (filterCompacted)
- [x] Unknown-context guard, tested
- [x] Subagent clamp both directions, tested
- [x] Tests pass
- [x] Typecheck clean
