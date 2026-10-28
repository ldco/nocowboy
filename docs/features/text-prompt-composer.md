# Typing a task from the phone

Roadmap item: `text-prompt-composer` (v1.7.0, phase `mobile`, P0).

## What changed

The phone client can now compose a task, keep the draft, send it, and lock the
screen while the answer streams in.

1. **Create, then `prompt_async`.** `POST /session` accepts an optional
   `Session.CreateInput` body, so the client sends `{}`. The prompt goes to
   `POST /session/{id}/prompt_async` with the exact server `PromptPayload`:
   `parts` (text/file), optional `model` (`{ providerID, modelID }`) and
   optional `agent`. The endpoint answers `204` after the prompt is accepted and
   forks the turn, so `sendPromptParts` resolves on the 204 and never waits for
   the assistant reply. Events arrive on `GET /event`, which the control plane
   already owns.
2. **Draft per session.** `state/draft-store.ts` defines an injectable
   `StoragePort` and a `localStorage` adapter. Keys are
   `nocowboy.prompt-draft:session:<id>` for an existing session and
   `nocowboy.prompt-draft:new:<directory>` before the first send. The first
   send creates the session (`POST /session`) and writes the draft under both
   keys, so a reload of `/compose` or of the new session restores the same text.
   A `204` clears both keys only when the field still holds what was submitted.
   Text typed (or a file attached) while the request is in flight is kept and
   persisted as the new draft, without `queued`, so the idle flush never
   re-sends it. A failed send leaves the keys untouched. Corrupt JSON is
   dropped and ignored; a quota or private-mode rejection flips `draftSaved`
   and shows a warning without breaking the field.
3. **Above the keyboard.** `state/keyboard.ts` computes the keyboard inset from
   `visualViewport.height + offsetTop` against `window.innerHeight` (zero on
   Android with `interactive-widget=resizes-content`, which already shrinks the
   layout viewport). `watchKeyboard` writes the single variable
   `--nb-keyboard-inset`; the composer is sticky at that inset and adds
   `env(safe-area-inset-bottom)` to its padding. The textarea measures its own
   `scrollHeight`, grows to 176 px (11 rem), then scrolls — the transcript is
   never pushed off screen.
4. **Never loses the text on failure.** A rejected create or prompt sets
   `status: "failed"`, keeps the text and attachments, shows the error with a
   Retry button, and leaves `sentAt` undefined. The copy names exactly what
   survives: text is saved, and when a file was attached it says the file stays
   on this screen only and must be re-attached after a reload. The draft is
   re-written on the same path, so a reload or app switch restores the text.
5. **Attachments.** Camera (`capture="environment"`) and file inputs feed
   `attach(File)`. Images and `text/plain` up to 10 MB become `data:` URLs in a
   `file` part (`mime`, `filename`, `url`); the server normalises image data URLs
   into image parts. Anything else is refused before its bytes are read, with a
   visible reason. The part renders through the existing timeline reducer.
6. **Model and agent per prompt.** `loadCatalog()` reads `GET /provider` and
   `GET /agent`; the selects list provider models and primary agents. With no
   selection the payload omits `model` and `agent`, so the project configuration
   resolves them. A catalogue failure leaves sending on the defaults.
7. **Busy session is never silent.** The composer reads the session status from
   the control plane. While `busy`/`retry` it queues (the default): the text
   stays in the field, a visible "Queued — this prompt will be sent when the
   session is idle" notice appears, the draft is persisted with `queued: true`,
   and the queued prompt flushes once when the session turns idle. The alternate
   `busyPolicy: "refuse"` refuses with a visible explanation and keeps the text.
8. **Voice composes into the same field.** The existing push-to-talk machine
   still only inserts a transcript; the composer now owns the text, so a
   transcript is appended there and the draft is saved like typed input.

## Where

- `packages/app/src/state/prompt-composer.ts` — DOM-free send/queue/retry state
  machine, attachment conversion, catalog.
- `packages/app/src/state/draft-store.ts` — storage port and localStorage
  adapter.
- `packages/app/src/state/keyboard.ts` — visual-viewport inset and textarea
  height calculations, CSS-variable binding.
- `packages/app/src/routes/composer.tsx` — `ComposerPanel` (session view and
  `/compose`) and the new-task screen; microphone, camera/file inputs,
  model/agent selects.
- `packages/app/src/routes/session.tsx`, `.../routes/sessions.tsx`,
  `.../app.tsx` — panel reuse, "New task" entry point, `/compose` route.
- `packages/app/src/api/client.ts`, `.../api/types.ts` — `createSession`,
  `sendPromptParts`, `listProviders`, `listAgents`, and the exact wire types.
- `packages/app/src/index.css` — sticky composer at `--nb-keyboard-inset`,
  safe-area padding, 11 rem field cap.
- `packages/app/test/prompt-composer.test.ts` — acceptance tests.

## How verified

The state machine is tested against a real `Bun.serve` fake that implements
`POST /session`, `POST /session/{id}/prompt_async`, `/session`, `/session/status`,
`/provider`, `/agent`, `/session/{id}/message` and `GET /event`:

- AC1 — sending text on a fresh composer issues `POST /session` then
  `POST /session/ses_1/prompt_async` with
  `{"parts":[{"type":"text","text":"…"}]}`; the fake answers `204` and never
  produces an assistant reply, and `submit()` still resolves `true`. A second
  Send while the first request is held open issues no second request.
- In-flight edits — the `prompt_async` POST is held open, `second thought` is
  typed, then the fake answers `204`: the field keeps `second thought`, the
  session-key draft holds it without `queued`, `flushQueued()` sends nothing and
  the request count stays at one. With no typing the same `204` still clears the
  field and the draft.
- AC2 — the draft survives a dispose/reload, is keyed per session, is ignored
  and removed when the stored JSON is corrupt, and does not break typing or
  sending when `setItem` throws `QuotaExceededError`. After a failed send the
  draft is still readable and restored by a new composer, on both the
  `/compose` key and the created session's key; a send that completes
  after the panel unmounts still clears the saved draft instead of leaving a
  duplicate prompt behind.
- AC3 — pure checks: iOS inset 300 px (800 layout − 500 visual), panned page
  200 px, Android resized layout 0 px, never negative; the composer adds
  `env(safe-area-inset-bottom)` to its own padding; `resolveInputHeight` clamps
  72 → 176 px and reports `scrolls` past the cap; `watchKeyboard` publishes only `--nb-keyboard-inset` and updates on
  `visualViewport.resize`.
- AC4 — a `500` on `prompt_async` keeps the text, sets `failed`, leaves
  `sentAt` undefined, persists the draft, and Retry sends the same prompt once
  the server recovers; with a photo attached the copy says the file must be
  re-attached after a reload and the draft contains only the text; a `500` on
  `POST /session` keeps the text under the new-prompt key.
- AC5 — a `File` photo becomes `{"type":"file","mime":"image/png",
  "filename":"photo.png","url":"data:image/png;base64,AQID"}`; a file part
  echoed over `GET /event` lands in the control plane timeline. An oversized
  photo and a PDF are refused before reading bytes.
- AC6 — `/provider` and `/agent` populate the catalogs; a default prompt omits
  `model` and `agent`; selecting them adds them to the payload.
- AC7 — while busy, `submit()` queues: no request, visible notice, persisted
  `queued: true`, restored as queued, then exactly one request after
  `flushQueued()` when idle. The refuse policy reports `BUSY_REFUSED` and keeps
  the text.
- Regression — the existing session-flow and voice suites (17) and the PWA
  suite (27) still pass, and the app typechecks and builds.

## Command output

```
$ cd packages/app && bun test test/prompt-composer.test.ts
 20 pass
 0 fail
 120 expect() calls
Ran 20 tests across 1 file.

$ cd packages/app && bun test
 64 pass
 0 fail
 473 expect() calls
Ran 64 tests across 4 files.

$ cd packages/app && bun test test/session-flow.test.ts test/voice-input.test.ts
 17 pass
 0 fail
 93 expect() calls
Ran 17 tests across 2 files.

$ cd packages/app && bun run typecheck
$ tsgo --noEmit

$ cd packages/opencode && bun test test/nocowboy/voice-transcribe.test.ts test/nocowboy/web-ui-embed.test.ts
 20 pass
 0 fail
 141 expect() calls
Ran 20 tests across 2 files.
```

## Residual risk

- Attachments are not persisted in the draft: a reload keeps the text and the
  queued flag but drops the camera photo. The file part is re-picked in one tap.
- The 10 MB cap is a client rule. Every image then travels as a base64 data URL
  inside the JSON body (≈1.33× the bytes); a slower radio makes that request
  longer, though it is still a `204` return, not an assistant wait.
- The server's image normaliser has its own limits. A photo that passes the
  client cap can still be rejected with `400`; the composer shows the error and
  keeps the text.
- `watchKeyboard` relies on `visualViewport` (iOS Safari 13+, Chrome 61+). A
  browser without it falls back to `innerHeight`, which still covers Android's
  `resizes-content` behaviour but not iOS.
- Queued prompts are in-memory plans to send once: they flush on the idle
  transition or on the explicit "Send now". A queued attachment set is lost on
  reload, and the queued text is never sent twice (the flush is guarded by the
  state machine).
