# Responsive web control client

**Item:** `web-control-client` (v1.7.0, P0)
**Status:** implemented

## What was wrong

`packages/app` was a real SolidJS SPA after `embedded-web-ui-bundle`, but it was still a
placeholder:

- `/` explained that the bundle was embedded and linked to a fake `/sessions/demo` route.
- `/sessions/:id` printed the route id. There was no project picker, no session list, no
  session timeline, no approvals and no network layer at all.
- Nothing sent `x-nocowboy-directory`, so the server would have answered every instance
  request for `process.cwd()` instead of the chosen project.
- The CSS was a desktop landing page: a centred 44rem panel, no safe-area insets, and
  several controls below the 44px touch target.
- A phone could not answer a permission prompt, answer a question or stop a running turn.

## What changed

### Pure TypeScript network and state layer

The client is split so every critical behaviour is testable without a DOM or jsdom:

| File | Purpose |
| --- | --- |
| `src/api/types.ts` | Wire types mirroring the Effect schemas in `groups/{project,session,permission,question,event}.ts` |
| `src/api/client.ts` | `fetch` client for `/project`, `/session`, `/session/status`, `/session/{id}/message`, `/permission`, `/question`, `/permission/{id}/reply`, `/question/{id}/reply`, `/question/{id}/reject`, `/session/{id}/abort` and the `/event` SSE stream. Attaches `x-nocowboy-directory` (URI-encoded, as `instance-context.ts` decodes it) to every request once a project is chosen. |
| `src/api/sse.ts` | Minimal spec-shaped SSE frame parser (multi-line `data:`, comments, `\r\n`/`\n`). |
| `src/state/timeline.ts` | `SessionTimeline` reducer keyed by part id: `message.updated`, `message.part.updated`, `message.part.delta`, `message.part.removed`, `message.removed`. Deltas are deduped by the stable bus event id; `hydrate()` replaces streamed text with the complete server part, so a reconnect cannot keep a truncated prefix. |
| `src/state/control-plane.ts` | One control plane owns the project selection, session rows (`status`, `model`, `cost`, permission + question counts), the open timeline, the approvals queue, the SSE connection and reconnect/refetch. It has no Solid imports and no timers other than the reconnect backoff. |
| `src/state/context.tsx` | Solid context/provider and a snapshot subscription hook; remembers the chosen directory in `localStorage`. |

There is deliberately **no polling**: the session list, open timeline and approvals tray are
updated by `/event`. The only refetch happens when the SSE stream ends, before reconnecting.

### Three screens and a global approvals tray

| File | Purpose |
| --- | --- |
| `src/routes/home.tsx` | Project picker: `GET /project`, choose a worktree, restore a previous choice |
| `src/routes/sessions.tsx` | Session list: live status pill, model, cost, pending approval badge, one-tap stop for busy rows |
| `src/routes/session.tsx` | Session view: streamed user/assistant text, reasoning, tool calls with input/output, tool diffs and patch file lists; stop button |
| `src/components/approvals-tray.tsx` | Fixed bottom tray on every screen: Allow/Reject permission, one-tap single-choice question answers, multi-select confirm, stop for the open session |
| `src/components/session-parts.tsx` | Part renderer (`text`, `reasoning`, `tool`, `patch`, `file`); renders `metadata.diff` / `metadata.filediff.patch` when a tool supplies it |
| `src/components/status-pill.tsx` | Idle / Working / Retrying / Offline pill |

`src/app.tsx` wires `/`, `/sessions` and `/sessions/:id`. `src/index.css` is mobile-first:
`100dvh` shell, safe-area insets on all four edges, 44px minimum touch targets, wrapping
text and internally scrolling `<pre>` blocks, so a 390x844 viewport has no horizontal page
scroll. `index.html` adds `viewport-fit=cover`. There is no PTY route or component.

### Why not import `@nocowboy/ui` components

`@nocowboy/ui` components are styled by the package's Tailwind layer: using them would pull
`@nocowboy/ui/styles`, Tailwind, KaTeX and ~60 component stylesheets into the embedded bundle,
and would add the package as a dependency of `packages/app`. The lazy-senior rule wins here:
the control surface is small, so it reuses the existing semantic roles and CSS variables and
adds no dependency. The component contracts (`Button`, status/tool/diff presentation) match
the desktop UI without importing its build pipeline.

### Build

No new dependencies. `vite build` still emits one JS chunk, one CSS chunk and the favicon;
`packages/opencode/script/web-ui.ts` embeds them unchanged.

## Verification

### End-to-end test against a real HTTP server

`packages/app/test/session-flow.test.ts` starts a real `Bun.serve` fake server (project,
sessions, status, permissions, questions, messages, SSE and all action endpoints) and drives
the real `ApiClient` + `ControlPlane` over `fetch`:

```
$ cd packages/app
$ bun test test/session-flow.test.ts
bun test v1.3.14 (0d9b296a)

 6 pass
 0 fail
 47 expect() calls
Ran 6 tests across 1 file. [159.00ms]
```

The same file is the roadmap verify directive and also passes from the verifier's cwd:

```
$ cd packages/opencode
$ bun test ../app/test/session-flow.test.ts
 6 pass
 0 fail
 47 expect() calls
```

What each test proves:

1. **Project scoping** — `/project` lists the workspaces; after selection every recorded
   request (sessions, status, permissions, questions, SSE, later actions) carries
   `x-nocowboy-directory` equal to `encodeURIComponent(worktree)`. A second test switches to
   another workspace and asserts the old SSE subscription is replaced by one carrying the new
   directory header.
2. **Session list mapping** — a real session + status map + permission/question lists become
   one row with `status.type === "busy"`, `model === "anthropic/claude-sonnet-4"`,
   `cost === 0.42` and `pendingApprovals === 3` (2 permissions + 1 question). A live
   `session.status` event flips it to idle and a live `message.updated` event raises the cost.
3. **Streaming without polling** — SSE `message.part.updated` and `message.part.delta`
   frames produce `"Hello from the stream"`, a completed `bash` tool part and a patch part.
   After the frames, the message endpoint was read exactly once and only one SSE connection
   exists.
4. **Approval actions** — the recorded POSTs are exactly
   `/permission/per_1/reply` (`{"reply":"once"}`), `/permission/per_2/reply`
   (`{"reply":"reject"}`), `/question/que_1/reply` (`{"answers":[["Recursive descent"]]}`)
   and `/session/ses_1/abort`, all with the directory header.
5. **Drop + dedupe** — the server drops the SSE stream mid-turn and now returns the complete
   part `"Hello world"`. The client refetches the open session (message reads 2) and
   reconnects (stream connections 2). Replaying the same delta event ids plus a full
   `message.part.updated` for the same part id leaves exactly one part and the text
   `"Hello world!"`.

### Quality gates

```
$ cd packages/app && bun run typecheck
$ tsgo --noEmit
(no diagnostics)

$ cd packages/app && bun run build
vite v7.3.5 building client environment for production...
✓ 38 modules transformed.
dist/index.html                  1.28 kB │ gzip:  0.68 kB
dist/assets/index--8aSJdaT.css  11.47 kB │ gzip:  2.94 kB
dist/assets/index-CaClJN0R.js   56.91 kB │ gzip: 19.82 kB
✓ built in 517ms

$ cd packages/opencode && bun test test/nocowboy/web-ui-embed.test.ts
 6 pass
 0 fail
 44 expect() calls
```

The embedding test rebuilds `packages/app`, regenerates the asset manifest and serves the
bundle through the production `serveUIEffect` path, so the new screens are in the binary.

## Acceptance criteria verdict

| # | Requirement | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | Project picker lists `/project`; later requests carry `x-nocowboy-directory` | **PASS** | `session-flow.test.ts` → "project picker selects a worktree and scopes every later request" |
| 2 | Session list shows live status, model, cost, pending approvals | **PASS** | test → "session list maps live status, model, cost and pending approvals" |
| 3 | Session view renders streamed output incl. tool calls and diffs, no polling | **PASS** | test → "session view applies streamed parts and never polls while SSE is open" |
| 4 | Permission allow/reject, question answer, abort hit the TUI endpoints | **PASS** | test → "approvals and abort hit the documented endpoints" |
| 5 | After SSE drop, refetch + part-id dedupe, no duplicate/truncated text | **PASS** | test → "a dropped SSE stream refetches the session and dedupes replayed parts" |
| 6 | 390x844 with safe-area insets, 44px targets, no horizontal scroll, no PTY | **PASS (CSS/manual)** | `src/index.css` + `index.html` `viewport-fit=cover`; no PTY route exists |

## Notes for the next item

The control plane is UI-agnostic: `ControlPlane` can back a desktop layout or a different
renderer without changes. `ApiClient` is the only place that knows about the directory
header, so the forthcoming auth hardening can add a token there without touching screens.
