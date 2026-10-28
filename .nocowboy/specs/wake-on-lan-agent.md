---
feature_id: "wake-on-lan-agent"
status: "spec"
---

# Spec: Wake the workstation from the phone (WoL sidecar)

## Feature
- **ID:** `wake-on-lan-agent`
- **Description:** A deliberately tiny sidecar on an always-on host exposing an authenticated `POST /wake` that emits one standard magic packet to one configured MAC and broadcast address. The PWA shows the Wake button only while the control server is unreachable and rate-limits it. Separate package, no arbitrary payloads.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
Nothing wake-on-lan related exists in the repo; there is no always-on sidecar package. It only becomes useful once the client and remote access work, hence P3.

## Files to change

| File | Change |
|------|--------|
| `packages/wol-agent/package.json` | workspace package `@nocowboy/wol-agent`, bin + typecheck + test |
| `packages/wol-agent/src/index.ts` | HTTP server: `POST /wake`, auth, rate limit, magic packet |
| `packages/wol-agent/src/packet.ts` | magic packet builder (6x 0xFF + 16x MAC) |
| `packages/wol-agent/test/wake.test.ts` | auth, packet bytes, only configured MAC/broadcast, 30s rate limit, unreachable-only UI contract |
| `packages/app/src/state/control-plane.ts` | expose "control server unreachable" and the Wake action state |
| `packages/app/src/routes/sessions.tsx` | Wake workstation button, shown only when unreachable |
| root `package.json` | add the workspace |
| docs/features/wake-on-lan-agent.md | behaviour and how to run it |

## Implementation steps

1. Magic packet is built from the configured MAC only; the request body carries nothing that reaches the wire.
2. Auth: shared secret header checked in constant time; missing/incorrect secret is 401 without leaking which part failed.
3. Rate limit: one wake per 30 seconds, answered with 429 + Retry-After.
4. The client shows the Wake button only after the control server has been unreachable, and hides it on the first successful request.

## Edge cases
- Broadcast send failure is reported, not swallowed.
- No configuration → the sidecar refuses to start with an actionable message.
- The sidecar is never part of the main binary.
