# Wake the workstation from the phone (WoL sidecar)

**Item:** `wake-on-lan-agent` (v1.7.0, P3)
**Status:** implemented

## What was wrong

When the workstation sleeps, the control server is unreachable, so the installed PWA can
render its shell but cannot load projects, sessions or anything else. Nothing in the repo
knew how to send a Wake-on-LAN packet, and there was no always-on process to ask: the TUI
binary is exactly the thing that is asleep.

## What changed

A deliberately tiny sidecar package, `packages/wol-agent` (`@nocowboy/wol-agent`), meant to
run on an always-on host such as a Raspberry Pi:

| File | Purpose |
| --- | --- |
| `packages/wol-agent/src/packet.ts` | `parseMac`, `isIpv4` and `buildMagicPacket`: 6 × `0xFF` + the 6-byte MAC repeated 16 times (102 bytes) |
| `packages/wol-agent/src/index.ts` | Env config with one actionable startup error, authenticated `POST /wake`, 30s rate limit, CORS preflight, UDP broadcast sender, CLI entry |
| `packages/wol-agent/test/wake.test.ts` | Exact packet bytes, auth, payload immunity, rate limit with an injected clock, send failures, config errors, PWA contract |
| `packages/app/src/state/control-plane.ts` | `unreachable` + `wake` in the snapshot, `wakeWorkstation()` with token and client cooldown |
| `packages/app/src/routes/sessions.tsx` | "Wake workstation" button rendered only while `wake.available` (sidecar configured and control server unreachable) |
| `packages/app/src/state/context.tsx` | Reads the sidecar URL/token from the Vite env at build time |
| `package.json` | Registers the workspace so `bun install` links it and turbo typechecks it |

No runtime dependency was added: the sidecar uses `node:http`, `node:dgram` and
`node:crypto` only. The main binary is untouched; the sidecar is a separate process.

### Configuration

All configuration comes from the environment. The process refuses to start if a required
value is missing or malformed, and names every problem in a single message.

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `WOL_AGENT_SECRET` | yes | — | Shared secret, at least 16 non-space characters. Clients send `Authorization: Bearer <secret>`. |
| `WOL_AGENT_MAC` | yes | — | Target NIC MAC (`aa:bb:cc:dd:ee:ff`, `aa-bb-…` or bare hex). Normalised and frozen at startup. |
| `WOL_AGENT_BROADCAST` | yes | — | IPv4 broadcast address, e.g. `192.168.1.255` or `255.255.255.255`. |
| `WOL_AGENT_PORT` | no | `9` | UDP destination port of the magic packet. |
| `WOL_AGENT_LISTEN_PORT` | no | `4098` | HTTP port the sidecar listens on. |
| `WOL_AGENT_LISTEN_HOST` | no | `0.0.0.0` | HTTP bind address. |
| `WOL_AGENT_ALLOWED_ORIGIN` | no | `*` | `Access-Control-Allow-Origin` for the browser PWA. |

Missing configuration example:

```text
$ bun run --cwd packages/wol-agent start
wake-on-lan agent is misconfigured:
  - WOL_AGENT_SECRET is missing: set it to a shared secret of at least 16 characters (the PWA sends it as "Authorization: Bearer <secret>")
  - WOL_AGENT_MAC is missing: set it to the workstation NIC MAC, e.g. aa:bb:cc:dd:ee:ff
  - WOL_AGENT_BROADCAST is missing: set it to the IPv4 broadcast address, e.g. 192.168.1.255

Example:
  WOL_AGENT_SECRET=<16+ chars> WOL_AGENT_MAC=aa:bb:cc:dd:ee:ff WOL_AGENT_BROADCAST=192.168.1.255 bun run --cwd packages/wol-agent start
```

### Running it

```text
$ WOL_AGENT_SECRET="$(cat /etc/nocowboy/wol.secret)" \
  WOL_AGENT_MAC=aa:bb:cc:dd:ee:ff \
  WOL_AGENT_BROADCAST=192.168.1.255 \
  bun run --cwd packages/wol-agent start
wake-on-lan agent listening on http://0.0.0.0:4098
  POST /wake → magic packet for aa:bb:cc:dd:ee:ff via 192.168.1.255:9
  rate limit: one wake per 30s
```

```text
$ curl -i -X POST http://raspberrypi.local:4098/wake \
    -H "Authorization: Bearer $WOL_AGENT_SECRET"
HTTP/1.1 200 OK
content-type: application/json; charset=utf-8
{"sent":true}
```

A second call within 30 seconds:

```text
HTTP/1.1 429 Too Many Requests
retry-after: 27
{"error":"rate limited","retryAfterSeconds":27}
```

The `packages/wol-agent` scripts are the same shape as sibling packages: `typecheck`
(`tsgo --noEmit`), `test` (`bun test`) and `start`.

### Security model

- **No payload path.** The request body is drained and ignored, and query parameters are
  ignored. The MAC, broadcast address and packet are derived once from validated
  startup configuration, so a caller cannot choose what goes on the wire.
- **Authenticated, constant-time.** The bearer secret is compared with
  `crypto.timingSafeEqual` over SHA-256 digests, which also equalises different lengths.
  A missing and a wrong secret produce the identical `401 {"error":"unauthorized"}`.
- **Rate limited after auth.** Unauthenticated calls cannot consume the 30s window.
  The limit is one wake per 30s, answered with `429` plus `Retry-After` in seconds.
- **Failures are reported.** A UDP send error becomes `502 {"error":"wake failed"}` and is
  logged; it is never swallowed, and it does not consume the cooldown.
- **CORS preflight only.** The preflight `OPTIONS /wake` is answered without auth because a
  preflight cannot carry `Authorization`; the real POST is always authenticated. The
  shared secret, not a cookie, authorises the call, so there is no CSRF credential ride-along.

### PWA behaviour

The client treats an error below HTTP as "control server unreachable": a rejected `fetch`
(connection refused, DNS failure, timeout) or a failed SSE stream read. Browsers reject with
`TypeError`; Bun throws an `Error` carrying a socket code (`ConnectionRefused`,
`ECONNREFUSED`, `ENOTFOUND`, …), so both shapes are classified. An HTTP error answer
(`4xx`/`5xx`) or an unreadable body still means the server is reachable and does not show
the button.

`ControlSnapshot` now exposes:

```ts
unreachable: boolean
wake: {
  available: boolean       // sidecar configured && unreachable
  phase: "idle" | "sending" | "sent" | "failed"
  retryAfterSeconds: number
  error?: string
}
```

The URL and token are build-time PWA configuration:

```text
VITE_WOL_AGENT_URL=http://raspberrypi.local:4098
VITE_WOL_AGENT_TOKEN=<same shared secret>
```

Without both values `wake.available` is always false and no button is rendered. While
available, the button posts to `<url>/wake` with the bearer token. The client mirrors the
sidecar's 30s window (`DEFAULT_WAKE_COOLDOWN_MS`): repeated taps inside the cooldown do not
issue an HTTP request, and a `429` from the sidecar adopts its `Retry-After`. The first
successful control-server request clears `unreachable`, and the button disappears.

`WOL_AGENT_ALLOWED_ORIGIN` can replace the default `*` with the exact PWA origin.

## Verification

```text
$ cd packages/wol-agent && bun test test/wake.test.ts
bun test v1.3.14 (0d9b296a)

 20 pass
 0 fail
 111 expect() calls
Ran 20 tests across 1 file. [134.00ms]

$ cd packages/wol-agent && bun run typecheck
$ tsgo --noEmit
(no diagnostics)

$ cd packages/app && bun test test/session-flow.test.ts
bun test v1.3.14 (0d9b296a)

 8 pass
 0 fail
 65 expect() calls
Ran 8 tests across 1 file. [177.00ms]

$ cd packages/app && bun run typecheck
$ tsgo --noEmit
(no diagnostics)

$ bun run typecheck            # repo root, turbo
   • Packages in scope: @nocowboy/app, …, @nocowboy/wol-agent, nocowboy-tui
   • Running typecheck in 15 packages
 Tasks:    14 successful, 14 total
Cached:    12 cached, 14 total
  Time:    484ms
```

What the sidecar suite proves:

1. **Exact packet** — 102 bytes, six `0xFF`, then the six MAC bytes sixteen times; all
   three MAC spellings parse, malformed input is rejected. The default dgram sender is also
   exercised for real: one datagram arrives on a loopback UDP socket with the exact bytes.
2. **Config** — normalisation, frozen config, one actionable message naming every missing
   variable, invalid secret/MAC/broadcast/port rejected.
3. **Auth** — missing and wrong tokens are the same `401` with no packet sent;
   `constantTimeEqual` handles different lengths.
4. **No arbitrary payload** — a JSON body and query parameters naming a different MAC,
   broadcast and port still emit the configured packet to the configured destination.
5. **Rate limit** — first `200`, immediate `429` with `retry-after: 30`, then `20` after ten
   injected seconds, allowed again after thirty; no extra sends.
6. **Transport** — CORS preflight, `405` for other methods, `404` for other paths, `502`
   on UDP failure followed by a successful retry (failure does not consume the cooldown).
7. **PWA contract** — `wake.available` is false while the control server answers and true
   after a transport failure (browser `TypeError` and Bun `ConnectionRefused` shapes), then
   false again after one successful request. An HTTP `500` or an unreadable body does not
   count as unreachable. The Wake action sends the bearer token, is suppressed by the client
   cooldown, and surfaces a `429`.

The app suite drives the same real HTTP path (`Bun.serve` control server + a real sidecar):
after the control server stops, `refreshSessions()` flips `unreachable`; the Wake action
posts `/wake` with the token; a second tap inside 30s makes no request; a restarted control
server hides the button.

## Acceptance criteria verdict

| # | Requirement | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | Authenticated `POST /wake` sends a standard magic packet | **PASS** | `wake.test.ts` → "sends exactly the configured packet…", auth tests; app → "offers Wake only while unreachable…" |
| 2 | Only configured MAC/broadcast; no arbitrary payload path | **PASS** | `wake.test.ts` → "ignores request payloads", "query parameters cannot choose…" |
| 3 | PWA shows "Wake workstation" only while the control server is unreachable | **PASS** | `wake.test.ts` → "Wake is offered only while…"; app → "hides Wake again on the first successful control request" |
| 4 | Repeated wakes are rate limited to one per 30 seconds | **PASS** | `wake.test.ts` → "allows one wake per 30 seconds…"; client cooldown asserted in both suites |

## Residual risks

- **TLS is out of scope.** The sidecar speaks plain HTTP and should live on a trusted LAN
  or behind a VPN/tailnet. Do not expose port 4098 to the internet.
- **The PWA token is a shared secret in the bundle.** Anyone who can load the installed PWA
  can read it, which is acceptable for a single-user LAN sidecar but means the PWA files are
  as sensitive as the secret.
- **CORS defaults to `*`.** Auth is the real boundary, but set `WOL_AGENT_ALLOWED_ORIGIN`
  to the exact PWA origin if the sidecar is reachable from untrusted networks.
- **The Wake button is on the sessions screen.** If a phone opens the PWA without a stored
  project directory, it stays on the project picker while the server is unreachable; the
  button is still rendered on `/sessions` (it is outside the directory gate). Extending the
  picker with the same notice would be a follow-up.
- **No discovery.** The sidecar URL is build-time configuration; mDNS dropdown is not part
  of this item.
