---
feature_id: "web-push-approvals"
status: "spec"
---

# Spec: Push notifications when a session needs a human

## Feature
- **ID:** `web-push-approvals`
- **Description:** When a session blocks on `permission.asked`, `question.asked` or `suggestion.shown`, send a Web Push so the phone lights up; tapping it deep-links to the exact approval. VAPID keys stay local, subscriptions are per device, invalid endpoints (410) are pruned, payloads carry only session title and kind — no prompt text or file contents.
- **Acceptance criteria:** `docs/roadmap.json` → `acceptance_criteria`

## Technical context
The bus already emits `permission.asked`, `question.asked`, `suggestion.shown`; only delivery is missing. `packages/app` is an installable PWA (`pwa-installable`) with a shell-only service worker that must now handle `push` and `notificationclick` without caching anything. The HTTP surface (`/event`, `/permission/{id}/reply`, `/question/{id}/reply`) already exists.

## Files to change

| File | Change |
|------|--------|
| `packages/opencode/src/nocowboy/webpush.ts` | VAPID keypair (generated once, stored locally), subscription store, send path, 410 pruning, dedupe by request id |
| `packages/opencode/src/nocowboy/webpush/subscription-store.ts` | Durable per-device subscriptions (survive restart) |
| `packages/opencode/src/server/routes/instance/httpapi/groups/push.ts` + handler | `GET /push/key`, `POST /push/subscribe`, `POST /push/unsubscribe` |
| bus subscription wiring | Map the three bus events to exactly one push per request id |
| `packages/app/src/state/push.ts` | `pushManager.subscribe`, permission prompt, POST the subscription |
| `packages/app/public/sw.js` (built worker) | `push` → `showNotification` with deep link; `notificationclick` → `clients.openWindow` |
| `packages/app/src/routes/session.tsx` | Deep-link target: focus the pending approval named by the notification |
| `packages/opencode/test/nocowboy/web-push.test.ts` | all five ACs |
| `packages/app/test/*` | deep-link mapping and subscription payload |

## Implementation steps

1. VAPID keys are generated on first use and stored next to the other local state; never shipped in the repo or in a payload.
2. Delivery is injectable (a `send` port) so tests never hit a real push service. Each of the three bus events produces one push per request id; a repeat of the same id is dropped.
3. Payload is `{sessionID, requestID, kind, title}` only — assert in a test that neither prompt text, file names nor diffs can reach it.
4. A 410 removes the subscription permanently; `POST /push/unsubscribe` removes the device explicitly. Both are tested including a restart of the store.
5. The service worker shows a notification with the deep link and focuses/opens the right URL on click.

## Edge cases
- Push service unreachable → log, do not fail the session.
- Unknown/expired subscription → pruned, not retried forever.
- Multiple devices → one push per device, each prunable independently.
