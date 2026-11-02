# TUI assembly — shared platform, NoCowboy feature layer (variant A)

> Roadmap id: `tui-assembly`.

## Decision

The TUI is assembled as **one shared render platform + a NoCowboy-owned feature
layer** (variant A). The render core (`@tui/*`) is not forked or moved: it stays
in `packages/opencode/src/cli/cmd/tui/` and both sides keep using it.

```
CLI entry (src/cli/registry.ts)
  └─ @/nocowboy/cli/cmd/tui/thread      (feature assembly, TuiThreadCommand)
       ├─ ./thread-daemon               (daemon attach path)
       └─ ./app                         (provider stack + render)
            └─ ./app-customizations     (NoCowboy-only effects/commands)
                 └─ @tui/*              (shared platform, one direction only)
```

Rule: **feature → platform** (`@/nocowboy/... → @tui/...`). The platform tree
must not import the feature tree:

```
rg -n "@/nocowboy" packages/opencode/src/cli/cmd/tui -g '*.ts' -g '*.tsx'
# (empty)
```

Package imports such as `@nocowboy/core`, `@nocowboy/sdk/v2` and
`@nocowboy/plugin/tui` are foundation, not the feature layer, and stay allowed.

## Module map

### Platform — `packages/opencode/src/cli/cmd/tui/` (`@tui/*`, 104 files)

| Area | Modules |
|---|---|
| Render plumbing | `renderer.ts`, `keymap.tsx`, `util/*` (clipboard, scroll, selection, audio, terminal, …), `ui/*` (dialog primitives, toast, link, spinner), `component/border.tsx`, `component/spinner.tsx` |
| Config + schema | `config/*` (`tui.ts`, `tui-schema.ts`, `keybind.ts`, `cwd.ts`, `tui-migrate.ts`, `title-icon.ts`) |
| Generic providers | `context/*`: route, sdk, sync, sync-v2, theme, local, project, kv, args, exit, event, editor, editor-zed, editor-selection, i18n + i18n-catalog + language, prompt types, command-palette, tui-config, suggestion-sync, path-format, … |
| Plugin runtime | `plugin/api.tsx`, `plugin/runtime.ts`, `plugin/slots.tsx`, `plugin/command-shim.ts` |
| Shell plumbing | `event.ts`, `layer.ts`, `attention.ts`, `desktop-notification.ts`, `win32.ts` |

### Feature — `packages/opencode/src/nocowboy/cli/cmd/tui/` (89 files)

| Area | Modules |
|---|---|
| Routes | `routes/home.tsx`, `routes/session/*` (session screen, sidebar, permission/question/network prompts, dialog-message/timeline/fork/subagent, footer, suggest, usage) |
| Content dialogs + prompt UI | `component/*`: dialog-agent(-model), dialog-model/provider, dialog-mcp/status/theme/session/tag/stash/skill/variant, workspace dialogs, `prompt/*`, changed-files, settings fields, workspace label, logos |
| Feature plugins | `feature-plugins/home/*`, `feature-plugins/sidebar/*` (context, files, footer, lsp, mcp, todo), `feature-plugins/system/*` (plugins, which-key, notifications, session-v2), `plugin/internal.ts` (the built-in plugin list) |
| App assembly | `app.tsx` + `app-customizations.tsx`, `attach.ts`, `thread.ts` + `thread-daemon.ts`, `worker.ts`, `validate-session.ts` |
| Feature contexts/helpers | `context/i18n-bridge.tsx`, `context/sidebar-state.tsx`, `context/tui-config-hot-reload.ts`, `feedback.ts`, `indexing-warning.ts`, `terminal-title.ts` |

## Inversions (platform no longer reaches into the feature)

| Old upstream → nocowboy edge | Resolution |
|---|---|
| `config/tui-schema.ts → title-icon` | schema data moved to platform `config/title-icon.ts` |
| `config/tui.ts → default-plugins` | default-plugin policy moved to config foundation `src/config/default-plugins.ts`; `@/nocowboy/config/default-plugins` remains a re-export |
| `context/i18n.tsx → nocowboy/ui/i18n` | catalog moved to platform `context/i18n-catalog.ts`; language resolution to `context/language.ts` |
| `context/tui-config.tsx` → nocowboy store | the reactive config store became the platform implementation (`NoCowboyTuiConfig` + `useTuiConfig`/`TuiConfigProvider`) |
| `context/sync.tsx → suggestion/tui/sync` | reducer moved to platform `context/suggestion-sync.ts` |
| `context/exit.tsx → nocowboy util/terminal` | terminal helper moved to platform `util/terminal.ts` |
| `context/route.tsx`, `context/prompt.tsx` → prompt component types | `PromptInfo`/`PromptRef` moved to platform `context/prompt.tsx`; the feature prompt re-exports them |
| `plugin/runtime.ts → plugin/internal.ts` (feature plugins) | runtime accepts `internalPlugins` from the app; `InternalTuiPlugin` is a platform type |
| `plugin/api.tsx → view-models / nutausik-client / prompt component` | API accepts `viewModels` and the `prompt` renderer from the app |
| `thread.ts`/`attach.ts`/`worker.ts` → daemon/cloud/budget | the process/assembly modules themselves moved to the feature layer |

The internal plugin list, façade view models and the prompt component are passed
into the platform as injected values at app assembly; the platform knows the
shapes, not the feature modules.

## What moved

All moves used `git mv`, so history follows each file. Clusters, verified
separately under the headless gate:

1. **Routes** — `routes/home.tsx`, `routes/session/**` (14 files).
2. **Content dialogs + prompt** — `component/**` except the two render
   primitives (`border`, `spinner`) that platform `ui/` needs (47 files).
   `dialog-provider.tsx`'s NoCowboy overrides are now
   `dialog-provider-overrides.tsx`; the provider options factory lives in
   `dialog-provider-options.tsx` to keep the dialog pair acyclic.
3. **Feature plugins** — `feature-plugins/**` (14 files) and `plugin/internal.ts`.
4. **App assembly** — `app.tsx`, `attach.ts`, `thread.ts`, `worker.ts`,
   `validate-session.ts`; the previous NoCowboy helper module became
   `app-customizations.tsx` and the daemon attach path `thread-daemon.ts`.
   Worker entrypoints in `script/build.ts` and the runtime fallback in
   `thread.ts` were updated to the new path.

Commands that still import the assembled feature by literal path were updated:
`src/cli/registry.ts`, `src/temporary.ts`, `src/nocowboy/commands.ts`, the
headless harness and the affected tests.

## Evidence

### AC3 — no upstream → feature import

```
$ rg -n "@/nocowboy" packages/opencode/src/cli/cmd/tui -g '*.ts' -g '*.tsx'
$ echo $?
1
```

Entry-point chain (the CLI imports the NoCowboy app, not the reverse):

```
src/cli/registry.ts:86   (await import("@/nocowboy/cli/cmd/tui/thread")).TuiThreadCommand
src/nocowboy/cli/cmd/tui/thread.ts:119   const app = await import("./app")
src/nocowboy/cli/cmd/tui/app.tsx:79      import * as NoCowboyApp from "./app-customizations"
```

`test/cli/tui/headless-harness.tsx` also mounts `@/nocowboy/cli/cmd/tui/app`.

### AC4 — typecheck and cycles

```
$ bun run typecheck            # root: bun turbo typecheck
 Tasks:    14 successful, 14 total
```

Cycle check: static import graph over `packages/opencode/src` (TS `@/` and
`@tui/` aliases + relative imports, extension/index probing), Tarjan SCC over
static `import … from` / side-effect imports (dynamic `import()` excluded).

```
static cycles total: 4   touching TUI: 0
```

The four remaining cycles are pre-existing foundation modules outside both TUI
trees. The TUI cycles removed here were: feature plugins ↔ `plugin/internal.ts`
(type-only), dialog-model ↔ dialog-provider, and editor ↔ editor-zed (type-only).

### AC5 — headless TUI harness, no skips

```
$ cd packages/opencode
$ bun test test/cli/tui/headless-render.test.tsx test/cli/tui/active-agent-indicator.test.tsx
 5 pass
 0 fail
Ran 5 tests across 2 files.

$ bun test test/cli/tui --reporter=junit --reporter-outfile=/tmp/tui-junit.xml
# junit totals: tests=141 failures=0 skipped=0
 141 pass
 0 fail
Ran 141 tests across 27 files.
```

The suite renders every sidebar tab, the prompt bar, the dialogs, the
active-agent indicator and the roadmap sidebar through the real provider stack.

### Commits

- `9275a69df9` — invert the platform → nocowboy edges (platform/foundation
  moves + injection seams).
- `ca9c8857b1` — assemble the feature layer under
  `packages/opencode/src/nocowboy/cli/cmd/tui/` and move the app assembly.

## Residual risk

- Historical documentation (`docs/archive`, backlog, changelog) still mentions
  the old `src/cli/cmd/tui/<feature>` paths; current reference docs point to the
  new tree through this document. Roadmap verify directives were repointed.
- The packaged worker path moved (`src/nocowboy/cli/cmd/tui/worker.ts`). Build
  defines `NOCOWBOY_WORKER_PATH`, and the source/dist fallback probes both the
  local worker and the dist-root feature path.
- `DialogModel` opens the provider list through a lazy `import()` by design;
  that is not a static cycle.
