---
feature_id: "web-access-tailnet"
status: "spec"
---

# Spec: Phone access without opening a port — tailnet detection and QR handoff

## Feature
- **ID:** `web-access-tailnet`
- **Description:** `nocowboy web` detects a local Tailscale, recommends `tailscale serve --bg <port>` and prints the resulting https URL; without Tailscale it lists LAN addresses with an explicit insecurity warning. `--qr` renders a scannable code containing only the URL.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
`cli/cmd/web.ts` prints localhost/LAN/mDNS addresses only; nothing in the repo mentions tailscale or qr. `mobile-auth-hardening` made a non-loopback bind require a password, so the remaining problem is getting the URL onto the phone safely.

## Files to change

| File | Change |
|------|--------|
| `packages/opencode/src/cli/cmd/web.ts` | `--qr` flag, tailnet detection, URL selection, warning for LAN fallback |
| `packages/opencode/src/cli/web-access.ts` | Pure helpers: tailscale probe, URL choice, QR payload/matrix rendering |
| `packages/opencode/test/nocowboy/web-access-tailnet.test.ts` | Detection on/off, QR payload contents, LAN warning |

## Implementation steps

1. Probe Tailscale without a new dependency: `tailscale status --json` / `tailscale ip -4` via the existing process runner, guarded by a timeout; never fail the command if the probe fails.
2. With Tailscale up, recommend `tailscale serve --bg <port>` and print the https URL; otherwise print LAN addresses plus an explicit warning that the connection is plain HTTP on the local network.
3. `--qr` renders a scannable QR (ANSI block matrix) whose payload is exactly the chosen URL — no password, no credentials, no query secrets.
4. Tests drive the probe with an injected runner: no real tailscale binary is required in CI.

## Edge cases
- Tailscale installed but logged out → treated as absent.
- QR payload never includes `NOCOWBOY_SERVER_PASSWORD` or Basic credentials.
- Non-loopback without a password still refuses to start (from `mobile-auth-hardening`).
