---
feature_id: "relay-default-gateway"
status: "spec"
---

# Spec: Remote relay fails loudly and has a real default gateway

## Feature
- **ID:** `relay-default-gateway`
- **Description:** Give the relay gateway a documented NoCowboy default, an actionable error when unset, status reporting of URL/state/last error, bounded backoff and no Kilo hostname left in the tree.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
`sessions.ts` read `NOCOWBOY_SESSION_INGEST_URL` with an empty-string default and fed it to RemoteWS; `import.ts` still fell back to `ingest.kilosessions.ai`; the remote handler collapsed every failure into a bare 401.

## Files to change

| File | Change |
|------|--------|
| `src/nocowboy-sessions/gateway.ts` | Resolution chain `NOCOWBOY_GATEWAY_URL` → legacy env → `gateway_url` config → documented default; validation and `ConfigError` |
| `src/nocowboy-sessions/sessions.ts` | Resolve before any socket; expose `remoteStatusReport()`; keep `lastError` |
| `src/nocowboy-sessions/remote-ws.ts` | ws(s) validation, bounded backoff 1s→60s, log every attempt |
| `src/cli/cmd/remote.ts`, `import.ts`, `httpapi/{groups,handlers}/remote.ts` | `--status` output, actionable errors, 400/401/500 classification |
| `packages/sdk/openapi.json` | Additive contract patch for the `/remote` surface |

## Implementation steps

1. Resolve and validate the gateway URL, rejecting query/fragment and non-http(s) values.
2. Fail before connecting, naming the setting, the legacy env and the default.
3. Print gateway, connection state and last error for `remote --status`.
4. Cap reconnect backoff and log each attempt without leaking the token.

## Edge cases
- Empty or whitespace env var → actionable error, not an empty socket.
- Legacy env keeps working but is reported as `source: legacy-env`.
- Errors from the enable endpoint are classified, never a bare 401.
