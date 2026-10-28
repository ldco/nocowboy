# SSE event resume

## What

`GET /event` now gives every Server-Sent Event a monotonic, generation-scoped
`id` and keeps a bounded per-instance replay buffer. A client that reconnects
with `Last-Event-ID` receives exactly the events it missed, in order, before
the live stream continues. If the requested point has already been evicted, or
belongs to another buffer generation, the server emits an explicit
`server.resync` frame instead of silently continuing with a gap.

Existing event names and `data` payloads are unchanged. The only wire changes
are the new `id:` line on every frame (which the SDK's SSE parser already
understands) and the new `server.resync` event type.

## Why

A phone that backgrounds the tab or crosses a cell boundary drops the SSE
connection. Without ids and replay the client can only start from "now" and
silently diverges from current state. With this change it can either catch up
incrementally or be told, explicitly, to refetch.

## How it works

### Files

- `packages/opencode/src/server/routes/instance/httpapi/event-replay.ts` — new
  module containing the pure `createEventLog` ring buffer, the real
  `heartbeatStream` producer, the per-instance registry, and the SSE frame
  stream.
- `packages/opencode/src/server/routes/instance/httpapi/handlers/event.ts` —
  reads `Last-Event-ID`, emits frame ids, and stops on instance disposal. The
  replay hub is built from the same `Bus.Service` the handler group already
  used before this feature.
- `packages/opencode/test/nocowboy/event-resume.test.ts` — acceptance tests.
- `packages/opencode/test/server/httpapi-event.test.ts` — parser updated for
  the added `id:` line.

### Scope and lifecycle

The replay buffer is **per instance**, keyed by the instance directory. All SSE
connections for one instance share the buffer; different instances have
independent buffers and ids. It starts with the first `/event` request for the
instance and is discarded when the instance is disposed.

The registry is deliberately independent of the request fibre and of
`InstanceState`/`ScopedCache`:

- `EventReplay.make(bus)` runs while the route layer is built and records the
  bus instance used by the rest of the server.
- The first connection for a directory starts one producer with
  `Effect.forkDetach`, so request completion or interruption cannot kill the
  history.
- A module-level disposer registered through `instance-registry` stops the
  producer and closes the subscriber queues when that directory is disposed.
- `connect` resolves only the instance directory eagerly. The registry lookup
  and the per-connection queue allocation happen when the response stream is
  materialised, under the web handler's empty service context.

This is the fix for the full-suite 503: an eager `ScopedCache` lookup inside
the request effect raced with `disposeAllInstances()` from another test file and
aborted the request. The stream no longer touches `ScopedCache` at all.

If the response stream never starts consuming, no queue exists yet; if it is
cancelled later, `Stream.ensuring` removes the subscriber.

### Ids

Ids are `<generation>-<sequence>`, for example `evt_9Xh...-42`. The generation
is allocated once per replay buffer; the sequence is a decimal counter. Every
emitted frame consumes the next sequence number, including `server.connected`,
`server.heartbeat`, and `server.resync`. Frames are serialized as:

```
id: evt_9Xh...-42
data: {"id":"evt_...","type":"session.updated","properties":{...}}

```

The JSON envelope in `data` is byte-for-byte the legacy payload. Only bus
events are stored in the replay buffer; connected/heartbeat/resync frames are
allocated ids but are not replayable.

The generation token is what makes a stale id safe: after an instance (and its
buffer) is recreated, numbering restarts, but an old id carries the old
generation and is rejected as `reason: "unknown"` even when its numeric
sequence happens to fall inside the new range.

### Replay and resync

On reconnect with `Last-Event-ID: <generation>-<N>`:

- If the generation matches and `N` is a retained point, all buffered events
  with sequence `> N` are sent first, in order, followed by live events.
- If `N` is older than the oldest retained event, the server sends one
  `server.resync` frame with
  `properties: { reason: "overflow", lastEventID: "<id>" }`.
- If the id is malformed, from another generation, ahead of the current
  high-water mark, or otherwise unknown, the server sends
  `properties: { reason: "unknown", lastEventID: "<id>" }`.

A fresh connection (no `Last-Event-ID`) starts with `server.connected` as
before. Resumed connections do not repeat `server.connected`; they continue the
id sequence.

### Bounded memory

The buffer is a fixed-size ring. Capacity defaults to `1024` events and can be
overridden per process with `NOCOWBOY_EVENT_REPLAY_CAPACITY` (invalid or
non-positive values fall back to the default with a warning). When full, the
oldest event is evicted and its sequence is remembered so a request at or below
it is reported as `overflow` rather than replayed with a hole.

### Heartbeats

The 10-second heartbeat is produced by the same per-instance producer as bus
events, so ids stay ordered on the wire, but heartbeat frames are never
appended to the ring. The real producer function is exported as
`heartbeatStream(events, interval)`; the test drives it with a 5 ms interval,
asserts that it emitted a frame with an id, and asserts that the replay log
size stayed `0`. A regression from `allocate` to `append` in the producer now
fails the test.

Mutation check performed: changing `allocate` to `append` in the real
`heartbeatStream` makes that test fail with `Expected: 0` / `Received: 1`;
the mutation was reverted and the test passes again.

## Verification

All commands were run from the worktree root unless noted.

```
$ cd packages/opencode && bun test test/nocowboy/event-resume.test.ts
 7 pass
 0 fail
 38 expect() calls
Ran 7 tests across 1 file. [2.63s]
```

```
$ cd packages/opencode && bun test \
    test/nocowboy/event-resume.test.ts \
    test/server/httpapi-event.test.ts \
    test/server/httpapi-workspace.test.ts \
    test/server/httpapi-workspace-routing.test.ts
 28 pass
 0 fail
 115 expect() calls
Ran 28 tests across 4 files. [8.79s]
```

Full server directory, second run (file-level parallel scheduling can move
timings between runs; the event and workspace tests are green in every run):

```
$ cd packages/opencode && bun test test/server/
 236 pass
 1 skip
 2 fail
 730 expect() calls
Ran 239 tests across 44 files. [43.00s]

(fail) HttpApi SDK > matches generated SDK prompt no-reply routes [5008.50ms]
(fail) HttpApi SDK > includes project skills in REST API prompt context [536.87ms]
```

Both remaining failures are pre-existing/environmental, not caused by this
feature:

- `matches generated SDK prompt no-reply routes` also fails in the full suite
  on the unmodified base tree. Base runs in this environment vary between
  `237 pass, 1 skip, 1 fail` (the no-reply test) and `235 pass, 1 skip, 3 fail`
  (the same test plus two 5-second `Server.listen` timeouts). No event/SSE test
  fails on base.
- `includes project skills in REST API prompt context` is an environment
  problem of this worktree type: a clean base checkout at the same commit with
  a fresh `bun install` fails the same test in isolation (`0 pass, 1 fail`),
  while the main checkout passes it (`1 pass`). Reverting the event handler to
  the base implementation in this worktree does not change the failure. The
  feature's own event tests pass in the full run.

One earlier full run additionally hit one `Server.listen` PTY websocket timeout
(`5005ms`); the repeat run above did not. Base runs hit the same family of
5-second listen timeouts intermittently.

```
$ bun turbo typecheck --force
 Tasks:    12 successful, 12 total
Cached:    0 cached, 12 total
  Time:    11.992s
```

```
$ bun run scripts/quality-ratchet.ts
empty catch blocks: 0 without an explanation (scanned 1)
as-any: 56 (baseline 60)
✅ quality ratchet passed
```

```
$ bun run scripts/ownership-manifest.ts --check
✅ ownership manifest in sync: 11 owned, 22 adapted, 6 generated patterns, 7 call sites
```

Acceptance criteria mapping:

1. Monotonic id on every event — `assigns a monotonic id to every SSE event`;
   unit assertions on `allocate`/`append` ids, including replay/resync/live.
2. `Last-Event-ID` replay, exactly once and in order —
   `replays missed events exactly once and in order from Last-Event-ID`.
3. Explicit overflow — `reports buffer overflow with an explicit resync instead
   of dropping events`; unknown ids covered by
   `treats unknown Last-Event-ID values as an explicit resync` and
   `rejects Last-Event-ID from a previous buffer generation`.
4. Heartbeats not buffered — `does not store heartbeat frames produced by the
   live heartbeat stream` (real producer, 5 ms interval, log size asserted).
5. Bounded memory with eviction — `keeps the replay buffer bounded by evicting
   the oldest events`.

## Operational notes

- `NOCOWBOY_EVENT_REPLAY_CAPACITY` controls stored events, not client queues.
  Live fan-out to a slow client uses an unbounded per-connection queue (same
  non-backpressure behaviour as the previous unbounded bus subscription).
- A `server.resync` frame means "discard incremental state and refetch". Clients
  that do not recognise the event type will simply ignore it, but they will not
  receive a silent gap.
- The replay registry is module-scoped per `EventReplay.make` call. A process
  that builds many temporary server layers (tests) accumulates one small hub per
  build; each hub's per-directory state is removed by the instance disposer.
