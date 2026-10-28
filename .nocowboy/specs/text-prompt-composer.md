---
feature_id: "text-prompt-composer"
status: "spec"
---

# Spec: Type a task from the phone — compose, keep the draft, send and walk away

## Feature
- **ID:** `text-prompt-composer`
- **Description:** The composer creates a session (`POST /session`) and submits through `POST /session/{id}/prompt_async` (returns 204) so the phone can be locked immediately. Drafts persist per session locally, the field stays above the virtual keyboard (`visualViewport` + safe-area), grows to a limit then scrolls, attachments are sent as file parts, model/agent are selectable, and a failed send never loses the text.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
Both endpoints exist (`groups/session.ts`): `session.create` and `session.prompt_async` (204, starts the session if needed). `PromptPayload` carries text/file/agent/subtask parts plus model and agent. `packages/app` has the control surface from `web-control-client` and the voice state machine from `voice-prompt-mobile`, which already inserts a transcript into a prompt field — the composer is where that field lives.

## Files to change

| File | Change |
|------|--------|
| `packages/app/src/state/composer.ts` | DOM-free state machine: create session, prompt_async, draft per session, retry, busy handling, attachments, model/agent |
| `packages/app/src/state/draft-store.ts` | localStorage-backed draft store (per session, versioned, corruption-safe) |
| `packages/app/src/routes/composer.tsx` | textarea that grows to a limit then scrolls, keyboard-safe layout, attach + model/agent pickers, Send |
| `packages/app/src/state/viewport.ts` | `visualViewport` → CSS variable / inset so the field is never under the keyboard |
| `packages/app/src/api/client.ts` | `createSession`, `promptAsync`, `providers`, `agents` |
| `packages/app/test/prompt-composer.test.ts` | all seven ACs against a real `Bun.serve` fake |
| `packages/app/src/index.css` | safe-area + keyboard-safe composer layout |

## Implementation steps

1. `send()` creates the session when needed, then calls `prompt_async`; it must NOT wait for the assistant reply. Assert the request returns as soon as the fake server answers 204.
2. Draft is written to localStorage on every keystroke (cheap, debounced) and restored on mount, including after a failed send and after reload.
3. The textarea's height grows with content up to a documented max, then scrolls internally; the composer is anchored above `env(safe-area-inset-bottom)` and above `visualViewport.height` changes.
4. Failure keeps the text, surfaces a retry and never marks the prompt as sent; busy session either queues (with a visible "queued" state) or refuses with a visible explanation — never silent loss.
5. Attachments are read into file parts with a size cap and appear in the transcript via the normal event stream.
6. Model/agent pickers read `/provider` and `/agent`, default to the project configuration, and pass the chosen ids in the payload.

## Edge cases
- localStorage unavailable/quota exceeded → composer still works, draft kept in memory, user told persistence is off.
- Reload during send → draft survives; a prompt that was accepted (204) is not re-sent on restore.
- Empty text with an attachment is a valid prompt; empty with nothing is not.
