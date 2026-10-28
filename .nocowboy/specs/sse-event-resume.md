---
feature_id: "sse-event-resume"
status: "spec"
---

# Spec: Event stream survives mobile reconnects (Last-Event-ID)

## Feature
- **ID:** `sse-event-resume`
- **Description:** Give SSE events monotonic ids and a bounded replay buffer keyed by `Last-Event-ID`, with explicit resync on overflow and heartbeats kept out of the buffer.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
`handlers/event.ts` emitted `id: undefined` and kept no history; `src/bus` has no buffer. A phone that backgrounds the tab loses everything between disconnect and reconnect.

## Files to change

| File | Change |
|------|--------|
| `.../httpapi/event-replay.ts` | Per-directory hub: ring buffer, monotonic `<generation>-<sequence>` ids, replay/resync plan, detached producer, disposer cleanup |
| `.../httpapi/handlers/event.ts` | Read `Last-Event-ID`, stream from the hub, stop on instance disposal |
| `test/nocowboy/event-resume.test.ts` | Replay, ordering, overflow, heartbeat, eviction, stale generation |

## Implementation steps

1. One hub per project directory, built from the server's existing `Bus.Service`.
2. `append` assigns an id and stores the frame; `allocate` assigns an id without storing (heartbeat).
3. On connect, atomically snapshot the buffer and register the live queue in one `Effect.sync`; defer the lookup into `Stream.unwrap`.
4. A stale/unknown `Last-Event-ID` (older than the eviction boundary or from another generation) yields `server.resync` with a reason.

## Edge cases
- Overflow is explicit, never a silent gap.
- Heartbeats never consume buffer capacity.
- The producer is not bound to the request fibre and cleans up on directory disposal.
