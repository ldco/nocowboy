---
feature_id: "voice-prompt-mobile"
status: "spec"
---

# Spec: Voice prompts from the phone — record, transcribe, edit, send

## Feature
- **ID:** `voice-prompt-mobile`
- **Description:** `POST /voice/transcribe` (Basic auth, multipart) accepts a browser recording and transcribes it through `experimental.speech_to_text_model` (declared but read by nothing) or a local whisper/ostt fallback. The phone client records push-to-talk with MediaRecorder, shows the transcript in the prompt field and sends only on an explicit tap.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
Voice input exists but is TUI-only (`voice-button.tsx`: ffmpeg + PulseAudio + ostt). A browser has none of those. `experimental.speech_to_text_model` is declared at `config.ts:403` and read nowhere; the `ai` SDK is already a dependency, so provider transcription needs no new package.

## Files to change

| File | Change |
|------|--------|
| `packages/opencode/src/server/routes/instance/httpapi/groups/voice.ts` | route definition + multipart schema |
| `packages/opencode/src/server/routes/instance/httpapi/handlers/voice.ts` | auth, size/duration caps, rate limit, transcription, temp-file deletion |
| `packages/opencode/src/nocowboy/voice/transcribe.ts` | provider path (`experimental.speech_to_text_model`) + local fallback; vocabulary hint from file names and symbols |
| `packages/opencode/test/nocowboy/voice-transcribe.test.ts` | webm/opus + mp4/aac accepted, corrupt/empty/oversized 400/413, temp file deleted, nothing in logs/session storage, hint passed, rate limit |
| `packages/app/src/voice/recorder.ts` | MediaRecorder push-to-talk state machine: record, cancel, transcribe, insert into prompt |
| `packages/app/src/components/voice-button.tsx` | push-to-talk UI in the composer |
| `packages/app/test/voice-input.test.ts` | record → transcript in field, cancel discards, never auto-sends, unconfigured → Web Speech API or explicit message |

## Implementation steps

1. Multipart endpoint validates content type, byte size and duration before handing anything to the model; every failure is 400/413 with a nameable reason.
2. Audio goes to a temp file that is deleted in a `finally`, including on throw; the bytes never reach logs, telemetry or session storage.
3. Transcription uses the configured model when present; the local `ostt`/whisper path is optional and reported as unavailable, not a 500.
4. A vocabulary hint (recent file names and symbols from the repomap) is passed to the model so `typecheck`, `OAuth`, `SSE` survive dictation.
5. The client never sends: the transcript lands in the prompt field for editing and only an explicit tap submits it.

## Edge cases
- Empty/zero-length recording → 400 "recording is empty".
- Oversized upload → 413 "recording exceeds N MB", checked before buffering the whole body where possible.
- No speech-to-text model configured → the client uses Web Speech API when available, otherwise states voice is not configured.
