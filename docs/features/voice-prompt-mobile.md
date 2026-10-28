# Voice prompts from the phone

Roadmap item: `voice-prompt-mobile` (v1.7.0, phase `mobile`, P1).

## What changed

The phone web client can now turn speech into an editable prompt without ever
sending audio off the device beyond the configured transcription provider.

1. **`POST /voice/transcribe`.** A raw instance route (multipart bodies do not fit
   the typed HttpApi model, same reason the PTY socket is raw). It sits behind the
   same router middleware as every other instance route, so Basic auth,
   `x-nocowboy-directory` routing and instance context apply unchanged. It accepts
   `webm/opus` (`audio/webm;codecs=opus`) and `mp4/aac` (`audio/mp4`, Safari's
   `MediaRecorder` output). The declared media type is checked against EBML/`ftyp`
   magic bytes, so a renamed text file is rejected before any provider sees it.
2. **Config-driven transcription.** `experimental.speech_to_text_model`
   (`provider/model`) is now read by `src/nocowboy/voice/transcribe.ts`. The model
   is resolved with `Provider.getTranscription`, which uses the provider's existing
   SDK/options and caches the model; transcription models missing from the chat
   catalog (`openai/whisper-1`) reuse the provider's SDK config. The provider call
   is `experimental_transcribe` from the already-present `ai` package. Because AI
   SDK 6 sniffs the media type from bytes and ISO-BMFF files carry a size box before
   `ftyp`, the model is wrapped to pin the client-declared media type.
3. **Audio is disposable.** The upload is written with mode `0600` to
   `mkdtemp(os.tmpdir())` — never inside the project — handed to the model port as
   a path, and the directory is removed in `finally`. Bytes are never logged and
   never stored in a session. The handler returns only `{ text }`.
4. **Hard limits and honest errors.** 25 MB per recording, 120 s duration
   (`duration_ms` field), 1 MB multipart overhead, 8 fields, 16 KB fields, plus a
   per-client sliding-window limiter (20 uploads/minute). Empty, corrupt,
   mismatched, truncated-multipart and oversized bodies return `400`/`413`;
   limits return `429`; missing config returns `503 voice_not_configured`; a
   configured but unusable model returns `503 speech_model_unavailable`; provider
   failures return `502`. Defects are caught at the route boundary too — the route
   never emits an unhandled `500`.
5. **Project vocabulary.** `src/nocowboy/voice/vocabulary.ts` scans at most 300
   names, depth 3, skipping `node_modules`/dot/build dirs, splits camelCase and
   snake_case while keeping acronym runs (`SSE`, `HTTP`, `URL`), and passes the
   result as the provider `prompt` option (e.g. OpenAI Whisper's prompt). Cached
   for 60 s per directory.
6. **Push-to-talk in the phone client.** `packages/app/src/state/voice-input.ts`
   is a DOM-free state machine: `idle → recording → transcribing → idle`, with an
   editable prompt string. `cancel()` discards the session and any in-flight
   transcript. The transcript is inserted into the prompt, never submitted.
   `submit()` is the only path to the sender, and it is called only by the Send
   tap. `media-recorder.ts` is the thin binding: `getUserMedia` + `MediaRecorder`
   (prefers `audio/webm;codecs=opus`, then `audio/mp4`), FormData upload with
   `duration_ms`, and a Web Speech API fallback.
7. **Not configured is plain.** If the server answers `voice_not_configured`, the
   client uses `SpeechRecognition`/`webkitSpeechRecognition` when available;
   otherwise the composer shows: “Voice is not configured. Set
   experimental.speech_to_text_model …”. Microphone denial says to allow the
   microphone.

## Where

- `packages/opencode/src/nocowboy/voice/transcribe.ts` — validation, temp file,
  model port, config-driven `Voice.Service`, `experimental_transcribe`.
- `packages/opencode/src/nocowboy/voice/vocabulary.ts` — bounded project hint.
- `packages/opencode/src/provider/provider.ts` — `getTranscription` resolver.
- `.../httpapi/handlers/voice.ts` — raw route, multipart limits, rate limiter,
  error mapping.
- `.../httpapi/server.ts` — mounts `voiceRoute` beside `ptyConnectRoute`; adds a
  `speechToText` layer override for tests.
- `packages/app/src/state/voice-input.ts` — state machine.
- `packages/app/src/state/media-recorder.ts` — MediaRecorder / upload / Web Speech.
- `packages/app/src/api/client.ts` — `transcribeVoice`, `sendPrompt`, multipart
  content-type handling.
- `packages/app/src/routes/session.tsx`, `packages/app/src/index.css` — composer.
- `packages/opencode/test/nocowboy/voice-transcribe.test.ts`,
  `packages/app/test/voice-input.test.ts` — acceptance tests.

The endpoint is deliberately not declared in the typed HttpApi groups: Effect's
HttpApi has no multipart payload contract, and declaring a JSON body would make
the generated SDK lie. The web client ships its own small multipart method. This
matches the raw-PTY precedent of mounting non-HttpApi routes in `server.ts`, but
unlike the PTY socket there is no typed endpoint to declare.

## How verified

Acceptance tests drive the real route layer and a real `Voice.Service` with an
injected model port (no provider/network calls):

- AC1 — valid webm/opus and mp4/aac uploads return the port transcript; the port
  receives `audio/webm` / `audio/mp4`.
- AC2 — empty → `400 empty_audio`, non-audio bytes → `400 corrupt_audio`, wrong
  media type → `400 unsupported_audio_type`, overlong → `413 audio_too_long`,
  unit test covers `413 audio_too_large` at 25 MB + 1, non-multipart → `400
  invalid_multipart`, rate limit → `429` with `rate_limited`.
- AC3 — the port asserts the temp file exists, is outside the project and holds
  the bytes; after the response the path is gone, and a random marker is absent
  from the log file and every file under the session storage directory.
- AC4/AC6 — the client machine tests assert the transcript lands in the prompt,
  cancel discards (including a late transcript and a release before
  `getUserMedia` resolves), submit is never called until the explicit `submit()`,
  and the not-configured path uses Web Speech or the plain message; a denied
  microphone is actionable.
- AC5 — the port receives a hint containing a project file symbol (`parser`).
- AC7 — limiter unit test (window expiry and idle-key eviction via the internal
  `onEvict` hook) plus an HTTP test that the 21st upload from one client is
  `429`; size/duration caps above.
- Default layer: a stub Config (`experimental.speech_to_text_model`) plus a stub
  Provider model proves the real `createDefaultService` path calls the AI SDK
  model with the pinned `audio/webm` media type and the vocabulary hint; the
  production route without config answers `503 voice_not_configured`.
- Basic auth: anonymous and wrong-password requests are `401`; correct Basic
  credentials reach the handler.
- Defects: a service that dies still answers `400 invalid_request` and writes
  `voice.transcribe.defect` at error level (asserted in the log file).
- Regression: the raw-route auth suite (2 tests) and instance HttpApi suite
  (5 tests) still pass; the phone client builds with Vite.

## Command output

```
$ cd packages/opencode && bun test test/nocowboy/voice-transcribe.test.ts
 13 pass
 0 fail
 79 expect() calls
Ran 13 tests across 1 file.

$ cd packages/opencode && bun run typecheck
$ tsgo --noEmit

$ cd packages/app && bun test test/voice-input.test.ts test/session-flow.test.ts
 15 pass
 0 fail
 75 expect() calls
Ran 15 tests across 2 files.

$ cd packages/app && bun run typecheck
$ tsgo --noEmit
```

## Residual risk

- The duration cap trusts the client's `duration_ms`; the 25 MB size cap is the
  hard resource bound. A malicious client can lie about duration but cannot
  exceed the byte limit.
- `experimental.speech_to_text_model` must name a provider that exposes a
  transcription model. The error says so (`speech_model_unavailable`); a local
  whisper/ostt server is not wired into this route.
- Cancelling a transcription discards the client-side result, but the provider
  request already sent is not aborted. A provider call that never settles keeps
  the temp file until the request/process ends; cleanup still runs in `finally`
  once it settles.
- Vocabulary is a hint for providers that accept `prompt` (OpenAI Whisper);
  other providers ignore it.
