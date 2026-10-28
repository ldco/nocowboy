# Web Push for approvals that need a human

**Item:** `web-push-approvals` (v1.7.0, phase `mobile`, P2)
**Status:** implemented

## What was wrong

A phone is useful precisely when nobody is looking at it. The mobile control client already
streamed `permission.asked`, `question.asked` and `suggestion.shown` over SSE, but a browser tab
that is closed — or a phone that is asleep — receives nothing. A session blocked on a permission
prompt could sit there until somebody opened the app and noticed the approvals tray.

Notifications also carry a privacy problem: the obvious implementation puts the prompt text, the
file path or the diff into the payload, which means it leaves the machine and is rendered by the
operating system. This feature sends only the session title, a generic body and the identifiers
needed to open the exact approval.

## What changed

### Server: VAPID, subscriptions and aes128gcm with `node:crypto`

`packages/opencode/src/nocowboy/webpush.ts` is the whole delivery path. It adds no dependency:
P-256 ECDH, HKDF-SHA256, AES-128-GCM and ECDSA are all in `node:crypto`, and they are exactly the
Web Push crypto stack (RFC 8291 content encryption, RFC 8292 VAPID).

| Piece | Contract |
| --- | --- |
| VAPID keys | Generated on first use, stored locally with the subscriptions. The public key is served to the browser; the private scalar never leaves `webpush.json`. |
| JWT | ES256, `aud` = the push service origin, `exp` = +12 h, `sub` = a contact address. Signed with `dsaEncoding: "ieee-p1363"` and sent as `Authorization: vapid t=…, k=…`. |
| Payload encryption | One aes128gcm record: ephemeral P-256 key, `salt`, `rs=4096`, record key id = 65-byte ephemeral public key, AES-128-GCM sealed payload (RFC 8291 key derivation: `WebPush: info\0` → PRK → CEK/nonce). |
| Headers | `Content-Encoding: aes128gcm`, `Content-Type: application/octet-stream`, `TTL: 300`, `Urgency: normal`, plus the VAPID authorization. |
| Send port | Production uses `fetch` with a 10 s timeout. Tests inject a capture port; the encryption and JWT are still exercised for real. |

Storage follows the existing local-state convention: a single JSON file under
`Global.Path.data/webpush.json` (override with `NOCOWBOY_WEBPUSH_FILE`). It is written atomically
(temp file + rename) with mode `0600`; the directory is `0700`. Starting the server does not touch
the disk — the file is created by the first enrollment or the first notification, so a read-only
data directory does not break server boot.

```json
{
  "vapid": { "publicKey": "<base64url raw P-256 point>", "privateKey": "<base64url scalar>" },
  "subscriptions": [
    { "id": "wp_…", "endpoint": "https://push.example/…", "keys": { "p256dh": "…", "auth": "…" },
      "createdAt": 1750000000000, "userAgent": "…" }
  ],
  "delivered": ["permission:per_…", "question:que_…"]
}
```

- **Per device, replace on re-subscribe.** A device is its endpoint; subscribing the same endpoint
  again replaces the keys instead of leaving a dead row.
- **Restart survival.** A new client built from the same file serves the same VAPID public key and
  the same subscriptions.
- **Dedupe.** The subscriber marks `${kind}:${requestID}` before the first `await`, so at most one
  push per request id; a failed delivery is not retried. A repeated bus event while the first push
  is in flight cannot send twice. The last 500 ids are persisted, so a restart does not replay an
  old request.
- **Pruning.** `404` and `410` (RFC 8030 "permanently gone") remove the endpoint from the file;
  other non-2xx responses are logged and the device is kept.
- **Unsubscribe.** `unsubscribe(endpoint)` removes the row and reports whether it existed.

`WebPush.startGlobal(client)` subscribes to the process-wide `GlobalBus`, which mirrors every
`Bus.publish` with the same payload. That matters on a restarted server: the subscriber exists from
instance bootstrap even if no browser has connected yet, and one subscriber covers every project
the process hosts (an instance-scoped `Bus.Service` would bind the subscription to whichever
directory happened to load first). It maps `Permission.Event.Asked`, `Question.Event.Asked` and
`Suggestion.Event.Shown` to `{ kind, sessionID, requestID }`, but only after a `usableID` boundary
check on both ids: each must be a non-empty trimmed string, and the stringified absences
`"undefined"` / `"null"` are rejected. `GlobalBus` hands the listener `payload: any`, so the
listener — not the callers — is the trust boundary. An event that fails validation is logged with
`log.warn` and skipped **before** `client.handle()`: no payload is built (so no
`/sessions/undefined?request=…` deep link) and no `${kind}:${requestID}` dedupe slot is consumed, so
a later well-formed event for the same request still delivers.
`WebPush.init()` starts it once per process from `NocowboyBootstrap` — but only when the state file
already exists, so a pure TUI process never creates a listener or a VAPID key. On a cold server the
first `POST /webpush/subscribe` calls `push.ensureStarted()` right after writing the file (the same per-file guard as `init()`).

The HTTP layer and the process-wide subscriber are separate clients over the same file. Both
`vapidPublicKey()` and every delivery reload the file, and a reload adopts the persisted VAPID key,
so a notification is always signed with the key the browser used as `applicationServerKey`.

Session title is read from the session table at send time. Nothing else from the request is read.

### The payload carries only the title, a generic body and identifiers

`notificationPayload()` is the only producer of push content and returns exactly:

```json
{
  "title": "<session title>",
  "body": "Permission needed" | "Question needs an answer" | "Suggestion needs input",
  "kind": "permission" | "question" | "suggestion",
  "sessionID": "ses_…",
  "requestID": "per_…",
  "url": "/sessions/<sessionID>?request=<requestID>&kind=<kind>"
}
```

The title is the session title derived from the conversation; no prompt text, file names, contents
or diffs are sent. The test publishes a bus event
carrying a distinctive secret in the permission patterns/metadata, the question text and the
suggestion actions, then decrypts every captured body and asserts the secret is absent from both
the plaintext and the raw ciphertext bytes, and that the JSON has exactly those six keys.

### HTTP API

Three instance routes in `packages/opencode/src/nocowboy/server/httpapi/groups/webpush.ts`, mounted
through `InstanceHttpApi` like every sibling (`InstanceContextMiddleware`,
`WorkspaceRoutingMiddleware`, `Authorization`):

| Route | Purpose |
| --- | --- |
| `GET /webpush/vapid` | `{ publicKey }` — raw P-256 public key, base64url, for `applicationServerKey` |
| `POST /webpush/subscribe` | `{ endpoint, keys: { p256dh, auth }, userAgent? }` → `{ id, endpoint, createdAt }`; 400 with the reason for a malformed endpoint/key. Endpoints must be `https:`; plain `http:` is accepted only for `localhost`, `127.0.0.1` and `[::1]` development, because the server will POST to the stored URL on every approval. |
| `POST /webpush/unsubscribe` | `{ endpoint }` → `{ removed }`; idempotent |

The handler layer yields a single `WebPush.Service`; the subscription callbacks start once when the
route layer is built, so pushes arrive even when no browser tab is connected.

### Browser: enrollment, service worker and deep link

| File | Purpose |
| --- | --- |
| `packages/app/src/pwa/push.ts` | `browserPushEnvironment`, `enablePush`, `disablePush`, `isPushEnabled`, `urlBase64ToUint8Array`. Asks for permission, fetches the VAPID key, calls `pushManager.subscribe({ userVisibleOnly: true })`, posts endpoint+keys, and on disable removes the server row before unsubscribing locally. |
| `packages/app/src/components/notification-toggle.tsx` | Header toggle; hidden where Web Push is unavailable, shows the failure reason in the title. |
| `packages/app/src/pwa/worker.ts` | `push` → `registration.showNotification(title, { body, tag: requestID, data: { url } })`. `notificationclick` → close, focus a same-origin window and `navigate(url)`, otherwise `openWindow(url)`. `parsePushPayload` whitelists title/body/url/requestID/kind and drops anything else; `notificationTarget` refuses cross-origin URLs and falls back to `/`. |
| `packages/app/public/sw.js` | Still a thin binding — `createWorker(self, …)` with the two generated placeholders. The new handlers live in the tested worker module. |
| `packages/app/src/components/approvals-tray.tsx` | Reads `?request=<id>` and highlights/scrolls the exact permission or question. |

The cache policy is unchanged: `push`/`notificationclick` never read or write the cache, and
`requestPlan` still sends every API route and `/event` straight to the network. The injected
deep link is a same-origin SPA path (`/sessions/:id`), which the existing router already serves.

## Verification

### Server suite

```
$ cd packages/opencode && bun test test/nocowboy/web-push.test.ts
bun test v1.3.14 (0d9b296a)

 11 pass
 0 fail
 119 expect() calls
Ran 11 tests across 1 file. [1439.00ms]
```

What it proves:

1. **Subscription persistence** — endpoint, `p256dh` and `auth` are on disk; a second client built
   from the same file returns the same VAPID key and list, and a notification sent by it is
   encrypted to the persisted subscription.
2. **Exactly one per request** — a real `Bus.Service` publishes `permission.asked` twice with the
   same request id and `question.asked` twice; captured sends are one permission and one question.
3. **Deep link** — the decrypted payload equals the exact six-field object, including
   `/sessions/<id>?request=<id>&kind=permission`.
4. **Pruning and unsubscribe** — two devices, the first answers `410`; only the second remains on
   disk. Unsubscribe removes it, a second unsubscribe returns `false`.
5. **No content in payload** — a secret in patterns/metadata, question text and suggestion actions
   never appears in plaintext or ciphertext; only the allowed keys are present.
6. **Real crypto** — a deterministic aes128gcm vector (fixed salt and ephemeral key) decrypts
   correctly and two runs produce identical bytes; the VAPID JWT is verified with the served
   public key, including `aud` and `exp`.
7. **VAPID consistency** — two clients over one file (the process-wide subscriber and the HTTP
   layer) end up with the same public key, and a delivery is signed with the key the browser used
   at subscription time.
8. **Endpoint allowlist** — `https://` is accepted, `http://example.com` is rejected with the
   message explaining the https requirement, and `http://127.0.0.1:8080` / `http://localhost:8080`
   are accepted as the deliberate loopback development exception.
9. **Allowlist is a load/send invariant, not a write-time check** — the state file is seeded by
   hand with an `http://169.254.169.254/...` row (pre-fix residue). A brand-new client built from
   that file drops the row on load, an approval event makes no request to it, and the delivered
   push only goes to the valid `https` row; after the event the poisoned row is gone from disk. A
   second case seeds *only* the invalid row and asserts no send at all and an emptied file. Both
   `validSubscription()` (load) and `handle()` (immediately before each POST) call
   `validateEndpoint()`, so a row that somehow became invalid in memory is refused and pruned too.
10. **Bus boundary rejects unusable ids** — a `permission.asked`-shaped event with a missing
    `sessionID`, one carrying the literal string `"undefined"` (the stringified absence that used
    to reach the deep link) and one with a missing `id` all produce no send and leave the persisted
    `delivered` ring empty. A valid event published afterwards still pushes, with
    `/sessions/<id>?request=per_boundary_ok&kind=permission` in the payload and exactly
    `permission:per_boundary_ok` in the ring.

### Service worker suite

```
$ cd packages/app && bun test test/pwa.test.ts
bun test v1.3.14 (0d9b296a)

 27 pass
 0 fail
 260 expect() calls
Ran 27 tests across 1 file. [23.00ms]
```

The five new cases cover: a push renders a notification with the exact deep link while dropping an
extra `prompt` field; a click navigates and focuses an existing window; a click with no window calls
`openWindow`; a cross-origin URL in either a push or a click falls back to `/`; a push without JSON
shows nothing. Every pre-existing cache, install, activate, fetch and registration assertion still
passes.

### Route exercise

```
$ cd packages/opencode && bun run script/httpapi-exercise.ts --mode effect --include webpush
PASS GET    /webpush/vapid                                   webpush.vapid
PASS POST   /webpush/subscribe                               webpush.subscribe
PASS POST   /webpush/subscribe                               webpush.subscribe.rejectsInsecure
PASS POST   /webpush/unsubscribe                             webpush.unsubscribe
summary pass=4 fail=0 skip=0 missing=7 extra=25
```

The second subscribe case posts `http://example.com/push` and asserts the 400 response contains the
https explanation, so the SSRF guard is proven through the real HTTP layer, not only through the
client unit test. (The 7 missing and 25 extra are the pre-existing legacy `/kilo` aliases,
unrelated to this change.)

### Builds and typechecks

```
$ cd packages/opencode && bun run typecheck
$ tsgo --noEmit
(no diagnostics)

$ cd packages/app && bun run typecheck
$ tsgo --noEmit
(no diagnostics)

$ cd packages/app && bun run build
Wrote dist/sw.js (version 5bad80455599, 8 precached entries, 5419 bytes)
```

The worker bundle is still exactly the shell: eight precache entries, none of them a data route.

## Acceptance criteria verdict

| # | Requirement | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | A device subscription is stored with endpoint and keys and survives a server restart | **PASS** | `web-push.test.ts` → "stores a device subscription … and survives a restart" (new client from the same file sends to the persisted endpoint) |
| 2 | `permission.asked` and `question.asked` each produce at most one push per request id (deduped; a failed delivery is not retried) | **PASS** | `web-push.test.ts` → "…each push at most once per request id" (real bus events, duplicate publishes) |
| 3 | Tapping the notification opens the exact session and approval | **PASS** | `web-push.test.ts` → "deep-links to the exact session and request" (payload URL); `pwa.test.ts` → click focuses/navigates or opens that URL; `approvals-tray.tsx` highlights `?request=` |
| 4 | `410 Gone` endpoints are pruned automatically and unsubscribe removes the device | **PASS** | `web-push.test.ts` → "prunes 410 Gone endpoints and unsubscribe removes the device" (file checked before and after) |
| 5 | No push payload contains prompt text, file contents or diffs | **PASS** | `web-push.test.ts` → "never puts prompt text, file names or diffs in the payload bytes" (secret absent from plaintext and ciphertext; exact key set) |

## Residual risk

- **No real push service was contacted in this environment.** The send port is injected in tests;
  encryption, JWT signing and response handling are real, but an actual delivery to FCM/APNs/Mozilla
  autopush still needs a physical device. A real service may also return `413` for an oversized
  message; the payload is ~200 bytes, far below the 4 KB record.
- **GlobalBus is process-local.** Two NoCowboy server processes do not share a subscriber; each one
  reads the same subscription file and would both send for their own bus events. Run one server per
  data directory, or accept a duplicate push when two processes host the same session.
- **iOS requires an installed Home Screen web app** for Web Push (16.4+). In a plain Safari tab the
  toggle reports that push is unavailable and stays off.
- **No retry queue.** A failed send is logged and marked delivered; the push service's own TTL
  retry still applies, but a 5xx does not schedule a local retry. This is deliberate: a stale
  approval notification is worse than none.
- **Dedupe is per server process plus the persisted ring.** If two NoCowboy server processes share
  one data directory and both receive the same bus event, the ring narrows the race but does not
  make it a distributed lock. The normal deployment is one server process per instance.
- **VAPID subject** defaults to `mailto:hello@nocowboy.dev`; some push services prefer a real
  contact address. It is configurable through the layer options, not yet through `nocowboy.json`.
- **Notification text is generic on purpose.** The title is the session title, which the user
  already named; no content-derived body is ever produced.
