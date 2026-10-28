---
feature_id: "web-control-client"
status: "spec"
---

# Spec: Responsive web client — run and approve sessions from a phone

## Feature
- **ID:** `web-control-client`
- **Description:** A SolidJS control surface built on the embedded SPA in `packages/app`: project picker, session list, session view with an always-reachable approvals tray. No PTY, no config editing.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
`embedded-web-ui-bundle` gave the binary a real SPA (`packages/app` + `packages/opencode/script/web-ui.ts`) but only three placeholder routes. The HTTP surface it needs already exists: `/project`, `/session`, `/session/{id}/message`, `/event` (SSE), `/permission/{id}/reply`, `/question/{id}/reply`, `/session/{id}/abort`. Every request must be scoped with `x-nocowboy-directory`. `sse-event-resume` adds `Last-Event-ID` replay server-side; the client still refetches on reconnect as the second line of defence.

## Files to change

| File | Change |
|------|--------|
| `packages/app/src/api/client.ts` | Typed client for the documented endpoints; sets `x-nocowboy-directory` after a project is chosen |
| `packages/app/src/api/sse.ts` | `text/event-stream` parser (multi-line `data:`, `id:`) |
| `packages/app/src/state/timeline.ts` | Part-id keyed reducer; dedupe by part id; hydrate on refetch |
| `packages/app/src/state/control-plane.ts` | Projects, session rows (status/model/cost/approvals), open session, approvals queue, reconnect → refetch |
| `packages/app/src/routes/{home,sessions,session}.tsx` | Project picker, session list, session view |
| `packages/app/src/components/approvals-tray.tsx` | Always-reachable allow/reject/answer/abort |
| `packages/app/src/index.css` | Mobile-first 390x844, safe-area insets, 44px touch targets, no horizontal scroll |
| `packages/app/test/session-flow.test.ts` | End-to-end against a real `Bun.serve` fake |

## Implementation steps

1. Keep the network/state layer DOM-free so it is testable with `bun test` (no jsdom).
2. Project selection sets the directory header for every later request, including a new `/event` stream.
3. Session list derives status/model/cost/pending-approvals from real responses and live events.
4. Session view applies SSE frames to the reducer; a dropped stream triggers a refetch of the open session and duplicated/overlapping parts collapse by part id.
5. Approvals tray is fixed above the content on every screen and calls the same endpoints the TUI uses.

## Edge cases
- No polling: the open session is read once and then updated by the event stream.
- Reconnect: refetch + dedupe, never duplicated or truncated text.
- No PTY screen, no config editing: it is a control surface.
