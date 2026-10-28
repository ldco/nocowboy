# Relay default gateway

Roadmap item: `relay-default-gateway` (v1.7.0, P2).

## What changed

The remote relay protocol was implemented but unreachable: `Sessions.enableRemote()`
read `NOCOWBOY_SESSION_INGEST_URL` with an empty-string fallback and passed `""`
to `RemoteWS`, so `nocowboy remote` and `POST /remote/enable` opened a dead
socket. The only in-tree default was the legacy Kilo-owned session ingest host.

This change gives the relay a real NoCowboy-owned default, resolves it from
config, fails loudly when the setting is explicitly disabled or malformed, and
exposes the configured URL and last error through status.

### Gateway resolution

Resolution order (first defined value wins):

1. `NOCOWBOY_GATEWAY_URL` environment variable
2. `NOCOWBOY_SESSION_INGEST_URL` (legacy environment variable)
3. `gateway_url` in `nocowboy.json` / `nocowboy.jsonc` / global config
4. **`https://relay.nocowboy.dev`** — the documented default

The default is defined once in
`packages/opencode/src/nocowboy-sessions/gateway.ts` and is also registered in
the shipped template `packaging/config/nocowboy.json`.

An explicitly empty or invalid value is a configuration error. The message names
all three settings, the default, and the fix:

```text
Relay gateway is not configured: "NOCOWBOY_GATEWAY_URL" is empty. Set "gateway_url" in nocowboy.json or the NOCOWBOY_GATEWAY_URL environment variable (legacy: NOCOWBOY_SESSION_INGEST_URL). Default gateway: https://relay.nocowboy.dev.
```

`nocowboy remote` exits `1` with that message instead of hanging on a socket.
The HTTP `POST /remote/enable` handler classifies the failure:
configuration errors are `400` with the message, credential errors stay `401`
with instructions, and unexpected failures are `500` with the real cause. It no
longer collapses every failure into a bare `401`.

### Status

`GET /remote/status` and `nocowboy remote --status` return/report:

- configured gateway URL and its source (`env`, `env (legacy)`, `config`, `default`)
- connection state (`enabled` + `connected`)
- last relay error (socket error, permanent close, heartbeat failure, or the
  configuration error text)

```text
$ nocowboy remote --status
Relay gateway: https://relay.nocowboy.dev (default)
Remote connection: disabled
Last error: none
```

With `gateway_url` in the project config:

```text
$ nocowboy remote --status
Relay gateway: https://relay.example.test (config)
Remote connection: disabled
Last error: none
```

### Reconnect backoff

`RemoteWS` now has explicit bounds: `1000ms` initial, `60000ms` cap, doubling
after each failed schedule. The cap is enforced with `Math.min`, so the delay
can never exceed `maxBackoff`. Every attempt and every scheduled reconnect is
logged with `remote-ws connect attempt` / `remote-ws reconnect scheduled`
(attempt number, delay, cap), and an invalid/relative gateway URL is rejected
before a `WebSocket` is constructed.

### Generated contract

`packages/sdk/openapi.json` is the source of truth for the HTTP contract. It is
patched **additively** for the affected paths only:

- `/remote/enable` 200 schema now exposes `url`, `source`, `lastError`; error
  responses are `400 RemoteEnableError`, `401 RemoteAuthError`,
  `500 RemoteFailureError`, each with `data.message`.
- `/remote/disable` and `/remote/status` 200 schemas expose the same status
  fields.
- `components.schemas` gains `RemoteEnableError`, `RemoteAuthError`,
  `RemoteFailureError`.
- `components.schemas.Config` gains `gateway_url: { "type": "string" }`.

The committed SDK TypeScript under `packages/sdk/js/src/v2/gen/` is **generated**,
not hand-written: `packages/sdk/js/script/build.ts` runs
`bun dev generate > openapi.json` and then `@hey-api/openapi-ts` with
`output: { path: "./src/v2/gen" }`. It is therefore not hand-edited here. A
generator run against the patched `openapi.json` (output to `/tmp`) produced:

```text
RemoteStatusResponses 200: enabled, connected, url?, source?, lastError?
RemoteEnableErrors: 400 RemoteEnableError, 401 RemoteAuthError, 500 RemoteFailureError
```

The committed gen will be refreshed by the normal SDK build step. A full
regeneration from the patched `openapi.json` was checked in `/tmp` and produced
unrelated churn in stale event/type sections (1243 changed lines), which is why
the established additive-patch practice was followed instead of rewriting
`src/v2/gen`. The new contract test reads `packages/sdk/openapi.json` and fails
if the remote status fields, error refs, error schemas, or `gateway_url`
disappear.

### Other fixes required for the relay path

- `authValid()` now checks `${gateway}/api/user` instead of a relative
  `/api/user`. The relative URL could never succeed in the standalone CLI, so
  a valid token was always reported as "failed to verify".
- `import.ts` resolves shares through the same gateway module instead of the
  legacy Kilo ingest host.
- `parseShareUrl()` now accepts NoCowboy share URLs (`app.nocowboy.dev` /
  `nocowboy.dev`) instead of the leftover Kilo app host.
- `packaging/config/nocowboy.json` points its `$schema` at
  `https://nocowboy.dev/config.json` and registers `gateway_url`.
- Fresh worktrees could not typecheck: the lock resolved
  `@effect/platform-node-shared` to an `rc` build that imports a missing
  `effect/ByteSize`, and `@nocowboy/nutausik` used `execa` without declaring it.
  The lock is pinned to `4.0.0-beta.65` and `execa` is declared.

## Why

- A relay with no address is not a feature; it is a silent failure.
- The old default was a foreign Kilo host. NoCowboy builds must not depend on it.
- Operators need to know which gateway is configured and why the last attempt
  failed without turning on debug logging.
- An unbounded/quiet reconnect loop hides outages and hammers the gateway.

## How verified

### New test

```text
$ bun test test/nocowboy/remote-gateway.test.ts
bun test v1.3.14 (0d9b296a)

 14 pass
 0 fail
Ran 14 tests across 1 file.
```

The file covers:

- default gateway and no Kilo relay/ingest hostname in the tree (excluding
  `node_modules`, `.git`, worktrees, and generated roadmap/changelog files that
  are immutable for this item and quote the bug);
- env/config precedence and empty/malformed errors;
- `enableRemote()` failing before `RemoteWS.connect` when the gateway is empty;
- status URL/source/state/last error and the `--status` report text;
- bounded backoff, monotonic attempt logging, and invalid URL rejection;
- failure classification (`400` config, `401` credentials, `500` other);
- source-level assertions that the relay code uses `Gateway.resolve`;
- an additive contract test against `packages/sdk/openapi.json`;
- a synthetic audit proving that the bare legacy session host and its ingest/
  relay-prefixed variants are all detected (the previous needle used
  `join(".")` on `kilo` + `sessions` and could never match the bare host);
- a negative control: a temporary file containing the bare legacy host made the
  real tree-wide audit fail with that file in `offenders`, then the file was
  removed.

### Existing tests touched by the change

```text
$ bun test test/nocowboy/sessions/remote-ws.test.ts \
    test/nocowboy/sessions/remote-sender.test.ts \
    test/nocowboy/sessions/remote-protocol.test.ts \
    test/nocowboy/nocowboy-sessions.test.ts \
    test/nocowboy/sessions/ingest-queue.test.ts \
    test/cli/import.test.ts
bun test v1.3.14 (0d9b296a)

 96 pass
 0 fail
Ran 96 tests across 6 files.
```

### SDK checks

```text
$ bun run --cwd packages/sdk/js typecheck
$ tsgo --noEmit

$ (cd packages/sdk/js && bun test)
 6 pass
 0 fail
 10 expect() calls
Ran 6 tests across 1 file. [30.00ms]
```

### Typecheck

```text
$ bun turbo typecheck --force
...
 Tasks:    12 successful, 12 total
Cached:    0 cached, 12 total
  Time:    24.951s
```

### Gates

```text
$ bun run scripts/quality-ratchet.ts
empty catch blocks: 0 without an explanation (scanned 1)
as-any: 56 (baseline 60)
✅ quality ratchet passed

$ bun run scripts/ownership-manifest.ts --check
✅ ownership manifest in sync: 11 owned, 22 adapted, 6 generated patterns, 7 call sites
```

### Manual CLI checks

```text
$ NOCOWBOY_GATEWAY_URL= HOME=/tmp/nocowboy-remote-status nocowboy remote
Relay gateway is not configured: "NOCOWBOY_GATEWAY_URL" is empty. ... Default gateway: https://relay.nocowboy.dev.
EXIT:1

$ HOME=/tmp/nocowboy-remote-status nocowboy remote
Unable to enable remote: no NoCowboy credentials found. Run `nocowboy auth login`.
EXIT:1

$ nocowboy remote --status
Relay gateway: https://relay.nocowboy.dev (default)
Remote connection: disabled
Last error: none
```

## Acceptance criteria

| # | Criterion | Verdict |
|---|---|---|
| 1 | Enabling remote without a configured gateway returns an actionable error naming the setting, not a dead socket | **PASS** — `enableRemote()` tests + manual CLI output; `RemoteWS.connect` is never called |
| 2 | Gateway URL comes from config with a documented default and no Kilo relay hostname remains | **PASS** — `Gateway.resolve`, config key `gateway_url`, shipped config, tree-wide relay-host audit + relay-source audit. Unrelated Kilo fixture hosts (AI gateway fixtures, upstream branding) are out of this item's scope |
| 3 | `nocowboy remote --status` reports configured URL, connection state and last error | **PASS** — `remoteStatusReport()` + `Gateway.formatStatus`, tested and manually run |
| 4 | Reconnect backoff is bounded and every attempt is logged | **PASS** — `backoff { initial, max }`, capped `Math.min`, `remote-ws connect attempt` / `reconnect scheduled` tests |

## Files

- `packages/opencode/src/nocowboy-sessions/gateway.ts` (new)
- `packages/opencode/src/nocowboy-sessions/sessions.ts`
- `packages/opencode/src/nocowboy-sessions/remote-ws.ts`
- `packages/opencode/src/cli/cmd/remote.ts`
- `packages/opencode/src/cli/cmd/import.ts`
- `packages/opencode/src/config/config.ts`
- `packages/opencode/src/nocowboy/server/httpapi/groups/remote.ts`
- `packages/opencode/src/nocowboy/server/httpapi/handlers/remote.ts`
- `packages/opencode/test/nocowboy/remote-gateway.test.ts` (new)
- `packages/opencode/test/cli/import.test.ts`
- `packages/sdk/openapi.json` (additive patch)
- `packaging/config/nocowboy.json`
- `script/extract-source-links.ts`
- `package.json`, `packages/nutausik/package.json`, `bun.lock`
