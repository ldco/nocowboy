import { render, TimeToFirstDraw, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { TopBar, BottomBar, ScreenProvider, useScreen } from "@/nocowboy/components/nocowboy-bars"
import { WorkbenchProvider } from "@/nocowboy/components/workbench"
import { FilesScreen } from "@/nocowboy/components/files-screen"
import { EditorScreen } from "@/nocowboy/components/editor-screen"
import { ExternalToolScreen } from "@/nocowboy/components/external-tool-screen"
import { SCREEN_LABEL_KEYS, type ScreenKey } from "@/nocowboy/ui/input-port"
// CommandsScreen removed
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import * as Clipboard from "@tui/util/clipboard"
import * as Selection from "@tui/util/selection"
import * as TuiAudio from "@tui/util/audio"
import {
  CliRenderEvents,
  MouseButton,
  TextAttributes,
  RGBA,
  type CliRenderer,
  type CliRendererConfig,
} from "@opentui/core"
import { RouteProvider, useRoute } from "@tui/context/route"
import { LastSession } from "./last-session"
import {
  Switch,
  Match,
  createSignal,
  Show,
  on,
  untrack,
  createEffect,
  createMemo,
  ErrorBoundary,
  onMount,
  onCleanup,
  batch,
  type ParentProps,
  type JSX,
} from "solid-js"
import { win32DisableProcessedInput, win32FlushInputBuffer, win32InstallCtrlCGuard } from "@tui/win32"
import { Flag } from "@nocowboy/core/flag/flag"
import semver from "semver"
import { DialogProvider, useDialog } from "@tui/ui/dialog"
import { DialogProvider as DialogProviderList } from "@/nocowboy/cli/cmd/tui/component/dialog-provider"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import { PluginRouteMissing } from "@/nocowboy/cli/cmd/tui/component/plugin-route-missing"
import { ProjectProvider } from "@tui/context/project"
import { EditorContextProvider } from "@tui/context/editor"
import { useEvent } from "@tui/context/event"
import { SDKProvider, useSDK } from "@tui/context/sdk"
import { isTurnAbortTimeout, turnAbortSignal } from "@/nocowboy/cli/cmd/tui/abort-turn" // nocowboy_change - bounded ESC abort
import { StartupLoading } from "@/nocowboy/cli/cmd/tui/component/startup-loading"
import { SyncProvider, useSync } from "@tui/context/sync"
import { SyncProviderV2 } from "@tui/context/sync-v2"
import { LocalProvider, useLocal } from "@tui/context/local"
import { DialogModel } from "@/nocowboy/cli/cmd/tui/component/dialog-model"
import { useConnected } from "@/nocowboy/cli/cmd/tui/component/use-connected"
import { DialogMcp } from "@/nocowboy/cli/cmd/tui/component/dialog-mcp"
import { DialogStatus } from "@/nocowboy/cli/cmd/tui/component/dialog-status"
import { DialogAuditTriage } from "@/nocowboy/cli/cmd/tui/component/dialog-audit-triage"
import { DialogThemeList } from "@/nocowboy/cli/cmd/tui/component/dialog-theme-list"
import { DialogHelp } from "@tui/ui/dialog-help"
import { DialogAgent } from "@/nocowboy/cli/cmd/tui/component/dialog-agent"
import { DialogAgentModel } from "@/nocowboy/cli/cmd/tui/component/dialog-agent-model"
import { DialogSessionList } from "@/nocowboy/cli/cmd/tui/component/dialog-session-list"
import { DialogConsoleOrg } from "@/nocowboy/cli/cmd/tui/component/dialog-console-org"
import { ThemeProvider, useTheme } from "@tui/context/theme"
import { Home } from "@/nocowboy/cli/cmd/tui/routes/home"
import { Session } from "@/nocowboy/cli/cmd/tui/routes/session"
import { Prompt } from "@/nocowboy/cli/cmd/tui/component/prompt"
import { PromptHistoryProvider } from "@/nocowboy/cli/cmd/tui/component/prompt/history"
import { FrecencyProvider } from "@/nocowboy/cli/cmd/tui/component/prompt/frecency"
import { PromptStashProvider } from "@/nocowboy/cli/cmd/tui/component/prompt/stash"
import { DialogAlert } from "@tui/ui/dialog-alert"
import { StatsDevWidget } from "@/nocowboy/stats-dev-widget"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import { ToastProvider, useToast } from "@tui/ui/toast"
import { ExitProvider, useExit } from "@tui/context/exit"
import { DialogSelect } from "@tui/ui/dialog-select"
import { Link } from "@tui/ui/link"
import { Sidebar, SidebarDivider } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { TuiEvent } from "@tui/event"
import { KVProvider, useKV } from "@tui/context/kv"
import { Provider } from "@/provider/provider"
import { ArgsProvider, useArgs, type Args } from "@tui/context/args"
import open from "open"
import { PromptRefProvider, usePromptRef } from "@tui/context/prompt"
import * as NoCowboyApp from "./app-customizations"
import {
  sidebarOpen,
  sidebarWidth,
  toggle as toggleSidebar,
  useSidebarResize,
} from "@/nocowboy/cli/cmd/tui/context/sidebar-state"
import { configureIcons } from "@/nocowboy/icons"
import { createAutopilotSessionFromLocal, launchAutopilot } from "@/nocowboy/cli/cmd/tui/component/autopilot-row" // nocowboy_change
import { TuiConfigProvider, useTuiConfig } from "@tui/context/tui-config"
// nocowboy_change: i18n context wired to the synced config language
import { NoCowboyI18n } from "@/nocowboy/cli/cmd/tui/context/i18n-bridge"
import { TuiConfig } from "@tui/config/tui"
import { TuiPluginRuntime } from "@tui/plugin/runtime"
import { createTuiApi } from "@tui/plugin/api"
import type { RouteMap } from "@tui/plugin/api"
import { internalTuiPlugins } from "@/nocowboy/cli/cmd/tui/plugin/internal"
import { createTuiViewModels } from "@/nocowboy/plugin-view-models"
import { memoryStatus } from "@/nocowboy/nutausik-client"
import { createTuiAttention } from "@tui/attention"
import { createDesktopNotifier } from "@tui/desktop-notification"
import { FormatError, FormatUnknownError } from "@/cli/error"
import { kitty, resetTerminalState } from "@tui/util/terminal"
import * as AppExit from "@/nocowboy/tui/app-exit"
import { CommandPaletteProvider, useCommandPalette } from "@tui/context/command-palette"
import { OpencodeKeymapProvider, registerOpencodeKeymap, useBindings, useOpencodeKeymap } from "@tui/keymap"

import type { EventSource } from "@tui/context/sdk"
import { DialogVariant } from "@/nocowboy/cli/cmd/tui/component/dialog-variant"
import { t } from "@tui/context/i18n"
import { createTuiRenderer, type TuiRendererFactory } from "@tui/renderer"
import { emitReadyMarker } from "@/nocowboy/perf/ready-marker"

const appBindingCommands = [
  "command.palette.show",
  "session.list",
  "session.new",
  "session.quick_switch.1",
  "session.quick_switch.2",
  "session.quick_switch.3",
  "session.quick_switch.4",
  "session.quick_switch.5",
  "session.quick_switch.6",
  "session.quick_switch.7",
  "session.quick_switch.8",
  "session.quick_switch.9",
  "model.list",
  "model.cycle_recent",
  "model.cycle_recent_reverse",
  "model.cycle_favorite",
  "model.cycle_favorite_reverse",
  "agent.list",
  "mcp.list",
  "agent.cycle",
  "agent.cycle.reverse",
  "variant.cycle",
  "variant.list",
  "provider.connect",
  "console.org.switch",
  "opencode.status",
  "theme.switch",
  "theme.switch_mode",
  "theme.mode.lock",
  "help.show",
  "docs.open",
  "app.debug",
  "app.console",
  "app.heap_snapshot",
  "terminal.suspend",
  "terminal.title.toggle",
  "app.toggle.animations",
  "app.toggle.file_context",
  "app.toggle.diffwrap",
  "app.toggle.paste_summary",
  "app.toggle.session_directory_filter",
  "sidebar.toggle",
] as const

function rendererConfig(_config: TuiConfig.Resolved): CliRendererConfig {
  const mouseEnabled = !Flag.NOCOWBOY_DISABLE_MOUSE && (_config.mouse ?? true)
  const keyboard = kitty()

  return {
    externalOutputMode: "passthrough",
    targetFps: 60,
    gatherStats: false,
    exitOnCtrlC: false,
    ...(keyboard ? { useKittyKeyboard: {} } : {}),
    autoFocus: false,
    openConsoleOnError: false,
    useMouse: mouseEnabled,
    // Fallback dimensions when terminal queries (ESC[14t]) don't receive
    // responses from piped/non-interactive terminals.
    width: process.stdout.columns || 80,
    height: process.stdout.rows || 24,
    consoleOptions: {
      keyBindings: [{ name: "y", ctrl: true, action: "copy-selection" }],
      onCopySelection: (text) => {
        Clipboard.copy(text).catch((error) => {
          console.error(`Failed to copy console selection to clipboard: ${error}`)
        })
      },
    },
  }
}

function errorMessage(error: unknown) {
  const formatted = FormatError(error)
  if (formatted !== undefined) return formatted
  if (
    typeof error === "object" &&
    error !== null &&
    "data" in error &&
    typeof error.data === "object" &&
    error.data !== null &&
    "message" in error.data &&
    typeof error.data.message === "string"
  ) {
    return error.data.message
  }
  return FormatUnknownError(error)
}

export type TuiInput = {
  url: string
  args: Args
  config: TuiConfig.Resolved
  onSnapshot?: () => Promise<string[]>
  directory?: string
  fetch?: typeof fetch
  headers?: RequestInit["headers"]
  events?: EventSource
}

export type TuiMountOptions = {
  /** Overrides the renderer factory. Production uses the default terminal renderer. */
  createRenderer?: TuiRendererFactory
  /** Skip the terminal theme query when the caller already knows the mode. */
  mode?: "dark" | "light"
  onExit?: () => void | Promise<void>
  onBeforeExit?: () => void | Promise<void>
  /**
   * Root subtree mounted inside the shared provider stack. Production mounts the
   * full app; render tests mount one screen so assertions stay deterministic.
   */
  root?: () => JSX.Element
}

export type TuiApp = {
  renderer: CliRenderer
  dispose(): Promise<void>
}

/**
 * Mounts the TUI provider tree on a renderer created through the injected
 * factory. This is the single seam shared by production and headless tests.
 */
export async function mountTui(input: TuiInput, options: TuiMountOptions = {}): Promise<TuiApp> {
  // Resolve the icon tier before the first paint: every component reads the
  // `icons` proxy during render, so a late switch would flash the wrong tier.
  configureIcons(input.config.icons)
  const createRenderer = options.createRenderer ?? createTuiRenderer
  const renderer = await createRenderer(rendererConfig(input.config))
  // Prewarm palette before ThemeProvider mounts so `system` theme avoids a first-paint fallback flash.
  void renderer.getPalette({ size: 16 }).catch(() => undefined)
  const mode = options.mode ?? (await renderer.waitForThemeMode(1000)) ?? "dark"

  await render(
    () => (
      <TuiProviders input={input} mode={mode} onExit={options.onExit} onBeforeExit={options.onBeforeExit}>
        {options.root ? options.root() : <App onSnapshot={input.onSnapshot} />}
      </TuiProviders>
    ),
    renderer,
  )

  return {
    renderer,
    async dispose() {
      renderer.destroy()
    },
  }
}

/**
 * Provider stack shared by the real TUI and headless render tests. The keymap is
 * bound to the renderer that is already attached; it is never created here.
 */
export function TuiProviders(
  props: ParentProps<{
    input: TuiInput
    mode: "dark" | "light"
    onExit?: () => void | Promise<void>
    onBeforeExit?: () => void | Promise<void>
  }>,
) {
  const renderer = useRenderer()
  const keymap = createDefaultOpenTuiKeymap(renderer)
  const offKeymap = registerOpencodeKeymap(keymap, renderer, props.input.config)
  onCleanup(() => offKeymap())

  const onExit = async () => {
    await props.onExit?.()
  }
  const onBeforeExit = async () => {
    await props.onBeforeExit?.()
  }

  return (
    <ErrorBoundary
      fallback={(error, reset) => (
        <ErrorComponent error={error} reset={reset} onBeforeExit={onBeforeExit} onExit={onExit} mode={props.mode} />
      )}
    >
      <OpencodeKeymapProvider keymap={keymap}>
        <ArgsProvider {...props.input.args}>
          <ExitProvider onBeforeExit={onBeforeExit} onExit={onExit}>
            <KVProvider>
              <ToastProvider>
                <RouteProvider
                  initialRoute={
                    props.input.args.continue
                      ? {
                          type: "session",
                          sessionID: "dummy",
                        }
                      : undefined
                  }
                >
                  <TuiConfigProvider config={props.input.config}>
                    <SDKProvider
                      url={props.input.url}
                      directory={props.input.directory}
                      fetch={props.input.fetch}
                      headers={props.input.headers}
                      events={props.input.events}
                    >
                      <ProjectProvider>
                        <SyncProvider>
                          {/* nocowboy_change: provide the i18n context from the synced config language */}
                          <NoCowboyI18n>
                            <SyncProviderV2>
                              <ThemeProvider mode={props.mode}>
                                <LocalProvider>
                                  <PromptStashProvider>
                                    <DialogProvider>
                                      <CommandPaletteProvider>
                                        <FrecencyProvider>
                                          <PromptHistoryProvider>
                                            <PromptRefProvider>
                                              <EditorContextProvider>{props.children}</EditorContextProvider>
                                            </PromptRefProvider>
                                          </PromptHistoryProvider>
                                        </FrecencyProvider>
                                      </CommandPaletteProvider>
                                    </DialogProvider>
                                  </PromptStashProvider>
                                </LocalProvider>
                              </ThemeProvider>
                            </SyncProviderV2>
                          </NoCowboyI18n>
                        </SyncProvider>
                      </ProjectProvider>
                    </SDKProvider>
                  </TuiConfigProvider>
                </RouteProvider>
              </ToastProvider>
            </KVProvider>
          </ExitProvider>
        </ArgsProvider>
      </OpencodeKeymapProvider>
    </ErrorBoundary>
  )
}

export function tui(input: TuiInput, options: TuiMountOptions = {}) {
  // promise to prevent immediate exit
  // oxlint-disable-next-line no-async-promise-executor -- intentional: async executor used for sequential setup before resolve
  return new Promise<void>(async (resolve) => {
    const unguard = win32InstallCtrlCGuard()
    win32DisableProcessedInput()

    const onExit = async () => {
      unguard?.()
      resolve()
    }
    const onBeforeExit = async () => {
      await TuiPluginRuntime.dispose()
      TuiAudio.dispose()
    }

    process.on("exit", resetTerminalState)

    await mountTui(input, { ...options, onExit, onBeforeExit })
  })
}

function App(props: { onSnapshot?: () => Promise<string[]> }) {
  const tuiConfig = useTuiConfig()
  const route = useRoute()
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const dialog = useDialog()
  const local = useLocal()
  const kv = useKV()
  const command = useCommandPalette()
  const keymap = useOpencodeKeymap()
  const event = useEvent()
  const sdk = useSDK()
  const toast = useToast()
  const themeState = useTheme()
  const { theme, mode, setMode, locked, lock, unlock } = themeState
  const sync = useSync()
  const exit = useExit()
  const promptRef = usePromptRef()
  const routes: RouteMap = new Map()
  // The shell-level sidebar (home, files, editor, git, db, api) is the same
  // right-anchored panel as the session one, and it must resize the same way:
  // a one-column divider on its left edge, tracked by the containing row.
  const resize = useSidebarResize(() => dimensions().width)
  let resizeRow: any
  const [routeRev, setRouteRev] = createSignal(0)
  const routeView = (name: string) => {
    routeRev()
    return routes.get(name)?.at(-1)?.render
  }
  const attention = createTuiAttention({ renderer, config: tuiConfig, kv, desktop: createDesktopNotifier() })

  const api = createTuiApi({
    tuiConfig,
    dialog,
    keymap,
    kv,
    route,
    routes,
    bump: () => setRouteRev((x) => x + 1),
    event,
    sdk,
    sync,
    local,
    theme: themeState,
    toast,
    renderer,
    attention,
    viewModels: createTuiViewModels({
      messages: (sessionID) => sync.data.message[sessionID] ?? [],
      model: () => local.model.current(),
      agent: () => local.agent.current(),
      vcsBranch: () => sync.data.vcs?.branch,
      terminalBench: (providerID, modelID) =>
        sync.data.provider.find((p) => p.id === providerID)?.models[modelID]?.terminalBench,
      memoryStatus: () => memoryStatus(),
    }),
    prompt: (props) => <Prompt {...props} />,
  })
  const [ready, setReady] = createSignal(false)
  TuiPluginRuntime.init({
    api,
    config: tuiConfig,
    dispose: () => attention.dispose(),
    internalPlugins: internalTuiPlugins,
  })
    .catch((error) => {
      console.error("Failed to load TUI plugins", error)
    })
    .finally(() => {
      setReady(true)
    })

  // Let selection copy/dismiss win ahead of normal bindings when the feature flag is on.
  const offSelectionKeys = keymap.intercept(
    "key",
    ({ event }) => {
      if (!Flag.NOCOWBOY_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
      Selection.handleSelectionKey(renderer, toast, event)
    },
    { priority: 1 },
  )
  onCleanup(() => {
    offSelectionKeys()
    attention.dispose()
  })

  onMount(() => {
    // Attach failures are already terminal in the client loop (no socket left
    // behind). Surface exactly one clear error instead of a silent dead UI.
    const off = sdk.attachError.on("error", (event) => {
      toast.show({ message: event.message, variant: "error" })
    })
    onCleanup(off)
  })

  // The consent check must wait for the KV read, not for a fixed delay.
  //
  // `kv.json` is read asynchronously. Checking `consent_152fz` on a timer reads
  // it before the file is loaded, so a user who already agreed can be asked
  // again; while that dialog is in the stack the prompt is blurred and takes no
  // keys or paste (2026-11-11: the TUI rendered, `ctrl+c` cancels reached the
  // server, yet no `session.prompt` was ever submitted). The readiness signal is
  // the only ordering that is true by construction.
  let consentChecked = false
  createEffect(() => {
    if (consentChecked || !kv.ready) return
    consentChecked = true
    if (kv.get("consent_152fz", false)) return
    void (async () => {
      // Let the first frame settle before a modal appears over it.
      await new Promise((r) => setTimeout(r, 500))
      const ok = await DialogConfirm.show(
        dialog,
        "Согласие на обработку данных (152-ФЗ)",
        [
          "NoCowboy хранит локально: историю сессий, память (NUTAUSIK), файлы конфигурации.",
          "Эти данные НЕ передаются третьим лицам.",
          "",
          "Продолжая, вы даёте согласие на обработку данных в соответствии с 152-ФЗ.",
          "Вы можете в любой момент удалить все данные через /forget.",
          "Подробнее: PRIVACY.md",
        ].join("\n"),
        "i_agree",
      )
      if (ok === true) kv.set("consent_152fz", true)
    })()
  })

  // Wire up console copy-to-clipboard via opentui's onCopySelection callback
  renderer.console.onCopySelection = async (text: string) => {
    if (!text || text.length === 0) return

    await Clipboard.copy(text)
      .then(() => toast.show({ message: t("common.copiedClipboard"), variant: "info" }))
      .catch(toast.error)

    renderer.clearSelection()
  }
  const [terminalTitleEnabled, setTerminalTitleEnabled] = createSignal(kv.get("terminal_title_enabled", true))
  const [done, setDone] = createSignal<Record<string, true>>({})
  const [pasteSummaryEnabled, setPasteSummaryEnabled] = createSignal(
    kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary),
  )

  NoCowboyApp.useSessionEffects({ route, sdk, sync })
  NoCowboyApp.useTuiConfigHotReload()

  // Update terminal window title based on current route and session
  createEffect(() => {
    if (!terminalTitleEnabled() || Flag.NOCOWBOY_DISABLE_TERMINAL_TITLE) return

    const titleDefault = NoCowboyApp.APP_TITLE

    const kiloTitle = NoCowboyApp.getTerminalTitle({
      route,
      base: titleDefault,
      sync,
      done: untrack(done),
      icon: tuiConfig.title_icon,
    })
    if (kiloTitle) {
      const id = kiloTitle.id
      if (id && kiloTitle.active && untrack(() => done()[id]) !== true) {
        setDone((prev) => ({ ...prev, [id]: true }))
      }
      renderer.setTerminalTitle(kiloTitle.title)
      return
    }
  })

  const args = useArgs()
  onMount(() => {
    batch(() => {
      if (args.agent) local.agent.set(args.agent)
      if (args.model) {
        const { providerID, modelID } = Provider.parseModel(args.model)
        if (!providerID || !modelID)
          return toast.show({
            variant: "warning",
            message: t("model.invalidFormat", { model: args.model }),
            duration: 3000,
          })
        local.model.set({ providerID, modelID }, { recent: true })
      }
      if (args.sessionID && !args.fork) {
        route.navigate({
          type: "session",
          sessionID: args.sessionID,
        })
      }
    })
  })

  let continued = false
  createEffect(() => {
    // When using -c, session list is loaded in blocking phase, so we can navigate at "partial"
    if (continued || sync.status === "loading" || !args.continue) return
    // The launcher restarts as `nocowboy --continue`; with two tabs the global
    // "most recent root session" sends both restarts to the same session. The
    // instance's own last-session file wins, and falls back to the old sort only
    // when it is absent or names a session that no longer exists.
    const match = LastSession.pickResumeSession({
      sessions: sync.data.session,
      lastSession: LastSession.read(),
    })
    if (match) LastSession.remember(match)
    if (match) {
      continued = true
      if (args.fork) {
        void sdk.client.session.fork({ sessionID: match }).then((result) => {
          if (result.data?.id) {
            route.navigate({ type: "session", sessionID: result.data.id })
          } else {
            toast.show({ message: t("session.forkFailed"), variant: "error" })
          }
        })
      } else {
        route.navigate({ type: "session", sessionID: match })
      }
    }
  })

  // Every switch updates the instance's resume target. The signal handler
  // flushes it again, so a SIGTERM during a switch cannot leave a stale id.
  createEffect(
    on(
      () => (route.data.type === "session" ? route.data.sessionID : undefined),
      (sessionID) => LastSession.remember(sessionID),
      { defer: true },
    ),
  )

  // Handle --session with --fork: wait for sync to be fully complete before forking
  // (session list loads in non-blocking phase for --session, so we must wait for "complete"
  // to avoid a race where reconcile overwrites the newly forked session)
  let forked = false
  createEffect(() => {
    if (forked || sync.status !== "complete" || !args.sessionID || !args.fork) return
    forked = true
    void sdk.client.session.fork({ sessionID: args.sessionID }).then((result) => {
      if (result.data?.id) {
        route.navigate({ type: "session", sessionID: result.data.id })
      } else {
        toast.show({ message: t("session.forkFailed"), variant: "error" })
      }
    })
  })

  createEffect(
    on(
      () => sync.status === "complete" && sync.data.provider.length === 0,
      (isEmpty, wasEmpty) => {
        // only trigger when we transition into an empty-provider state
        if (!isEmpty || wasEmpty) return
        dialog.replace(() => <DialogProviderList />)
      },
    ),
  )

  const connected = useConnected()
  const appCommands = createMemo(() =>
    [
      {
        name: "command.palette.show",
        title: "Commands",
        category: "System",
        hidden: false,
        run: () => command.show(),
      },
      {
        name: "session.list",
        title: "Switch session",
        category: "Session",
        suggested: sync.data.session.length > 0,
        slashName: "sessions",
        slashAliases: ["resume", "continue"],
        run: () => {
          dialog.replace(() => <DialogSessionList />)
        },
      },
      {
        name: "session.new",
        title: "New session",
        suggested: route.data.type === "session",
        category: "Session",
        slashName: "new",
        slashAliases: ["clear"],
        run: () => {
          route.navigate({
            type: "home",
          })
          dialog.clear()
        },
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        name: `session.quick_switch.${i + 1}`,
        title: `Switch to session in quick slot ${i + 1}`,
        category: "Session",
        hidden: true,
        run: () => {
          local.session.quickSwitch(i + 1)
        },
      })),
      // nocowboy_change: unattended runs in the command palette (Ctrl+P).
      {
        name: "session.roadmap",
        title: "Finish the roadmap (unattended)",
        category: "Session",
        run: () =>
          void launchAutopilot({
            sdk,
            toast,
            command: "roadmap",
            sessionID: route.data.type === "session" ? route.data.sessionID : undefined,
            createSession: () =>
              createAutopilotSessionFromLocal({
                sdk,
                toast,
                currentAgent: () => local.agent.current(),
                currentModel: () => local.model.current(),
                currentVariant: () => local.model.variant.current(),
                navigate: (sessionID) => route.navigate({ type: "session", sessionID }),
              }),
          }),
      },
      // The project audit button: the same agent + scan path as `/project-audit`,
      // live progress and Esc cancellation in the chat row. It never imports
      // the backlog and never edits docs/roadmap.json.
      {
        name: "project.audit",
        title: "Run the project audit",
        category: "System",
        run: () =>
          void launchAutopilot({
            sdk,
            toast,
            command: "project-audit",
            successMessage: t("audit.runStarted"),
            sessionID: route.data.type === "session" ? route.data.sessionID : undefined,
            createSession: () =>
              createAutopilotSessionFromLocal({
                sdk,
                toast,
                currentAgent: () => local.agent.current(),
                currentModel: () => local.model.current(),
                currentVariant: () => local.model.variant.current(),
                navigate: (sessionID) => route.navigate({ type: "session", sessionID }),
              }),
          }),
      },
      {
        name: "session.autopilot",
        title: "Autopilot — arm/pause the current goal",
        category: "Session",
        run: () =>
          void launchAutopilot({
            sdk,
            toast,
            command: "autopilot",
            arguments: "toggle",
            successMessage: "Autopilot toggled",
            sessionID: route.data.type === "session" ? route.data.sessionID : undefined,
            createSession: async () => {
              toast.show({ message: t("app.openSessionAutopilot"), variant: "error" })
              return undefined
            },
          }),
      },
      {
        name: "session.stats_dev",
        title: "Developer tool-call statistics",
        category: "System",
        slashName: "stats-dev",
        run: () => {
          dialog.replace(() => (
            <StatsDevWidget
              configPath={(sync.data.config as { dev_mode?: { path?: string } }).dev_mode?.path}
            />
          ))
        },
      },
      {
        name: "model.list",
        title: "Switch model",
        suggested: true,
        category: "Agent",
        slashName: "models",
        run: () => {
          dialog.replace(() => <DialogModel />)
        },
      },
      {
        name: "model.cycle_recent",
        title: "Model cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycle(1)
        },
      },
      {
        name: "model.cycle_recent_reverse",
        title: "Model cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycle(-1)
        },
      },
      {
        name: "model.cycle_favorite",
        title: "Favorite cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycleFavorite(1)
        },
      },
      {
        name: "model.cycle_favorite_reverse",
        title: "Favorite cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycleFavorite(-1)
        },
      },
      {
        name: "agent.list",
        title: "Switch agent",
        category: "Agent",
        slashName: "agents",
        run: () => {
          dialog.replace(() => <DialogAgent />)
        },
      },
      {
        name: "agent.model",
        title: "Agent models",
        category: "Agent",
        slashName: "agent-models",
        run: () => {
          dialog.replace(() => <DialogAgentModel />)
        },
      },
      {
        name: "mcp.list",
        title: "Toggle MCPs",
        category: "Agent",
        slashName: "mcps",
        run: () => {
          dialog.replace(() => <DialogMcp />)
        },
      },
      {
        name: "agent.cycle",
        title: "Agent cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          local.agent.move(1)
        },
      },
      {
        name: "variant.cycle",
        title: "Variant cycle",
        category: "Agent",
        run: () => {
          local.model.variant.cycle()
        },
      },
      {
        name: "variant.list",
        title: "Switch model variant",
        category: "Agent",
        hidden: local.model.variant.list().length === 0,
        slashName: "variants",
        run: () => {
          dialog.replace(() => <DialogVariant />)
        },
      },
      {
        name: "agent.cycle.reverse",
        title: "Agent cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          local.agent.move(-1)
        },
      },
      {
        name: "provider.connect",
        title: "Connect provider",
        suggested: !connected(),
        slashName: "connect",
        run: () => {
          dialog.replace(() => <DialogProviderList />)
        },
        category: "Provider",
      },
      ...(sync.data.console_state.switchableOrgCount > 1
        ? [
            {
              name: "console.org.switch",
              title: "Switch org",
              suggested: Boolean(sync.data.console_state.activeOrgName),
              slashName: "org",
              slashAliases: ["orgs", "switch-org"],
              run: () => {
                dialog.replace(() => <DialogConsoleOrg />)
              },
              category: "Provider",
            },
          ]
        : []),
      {
        name: "audit.triage",
        title: "Audit triage",
        slashName: "audit-triage",
        run: () => {
          dialog.replace(() => <DialogAuditTriage />)
        },
        category: "System",
      },
      {
        name: "opencode.status",
        title: "View status",
        slashName: "status",
        run: () => {
          dialog.replace(() => <DialogStatus />)
        },
        category: "System",
      },
      {
        name: "theme.switch",
        title: "Switch theme",
        slashName: "themes",
        run: () => {
          dialog.replace(() => <DialogThemeList />)
        },
        category: "System",
      },
      {
        name: "theme.switch_mode",
        title: mode() === "dark" ? "Switch to light mode" : "Switch to dark mode",
        run: () => {
          setMode(mode() === "dark" ? "light" : "dark")
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "theme.mode.lock",
        title: locked() ? "Unlock theme mode" : "Lock theme mode",
        run: () => {
          if (locked()) unlock()
          else lock()
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "help.show",
        title: "Help",
        slashName: "help",
        run: () => {
          dialog.replace(() => <DialogHelp />)
        },
        category: "System",
      },
      {
        name: "docs.open",
        title: "Open docs",
        run: () => {
          open(NoCowboyApp.DOCS_URL).catch(() => {})
          dialog.clear()
        },
        category: "System",
      },
      AppExit.command(exit),
      {
        name: "app.debug",
        title: "Toggle debug panel",
        category: "System",
        run: () => {
          renderer.toggleDebugOverlay()
          dialog.clear()
        },
      },
      {
        name: "app.console",
        title: "Toggle console",
        category: "System",
        run: () => {
          renderer.console.toggle()
          dialog.clear()
        },
      },
      {
        name: "app.heap_snapshot",
        title: "Write heap snapshot",
        category: "System",
        run: async () => {
          const files = await props.onSnapshot?.()
          toast.show({
            variant: "info",
            message: t("app.heapSnapshot", { files: files?.join(", ") ?? "" }),
            duration: 5000,
          })
          dialog.clear()
        },
      },
      {
        name: "terminal.suspend",
        title: "Suspend terminal",
        category: "System",
        hidden: true,
        enabled: process.platform !== "win32",
        run: () => {
          process.once("SIGCONT", () => {
            renderer.resume()
          })

          renderer.suspend()
          process.kill(0, "SIGTSTP")
        },
      },
      {
        name: "terminal.title.toggle",
        title: terminalTitleEnabled() ? "Disable terminal title" : "Enable terminal title",
        category: "System",
        run: () => {
          setTerminalTitleEnabled((prev) => {
            const next = !prev
            kv.set("terminal_title_enabled", next)
            if (!next) renderer.setTerminalTitle("")
            return next
          })
          dialog.clear()
        },
      },
      {
        name: "app.toggle.animations",
        title: kv.get("animations_enabled", true) ? "Disable animations" : "Enable animations",
        category: "System",
        run: () => {
          kv.set("animations_enabled", !kv.get("animations_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.file_context",
        title: kv.get("file_context_enabled", true) ? "Disable file context" : "Enable file context",
        category: "System",
        run: () => {
          kv.set("file_context_enabled", !kv.get("file_context_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.diffwrap",
        title: kv.get("diff_wrap_mode", "word") === "word" ? "Disable diff wrapping" : "Enable diff wrapping",
        category: "System",
        run: () => {
          const current = kv.get("diff_wrap_mode", "word")
          kv.set("diff_wrap_mode", current === "word" ? "none" : "word")
          dialog.clear()
        },
      },
      {
        name: "app.toggle.paste_summary",
        title: pasteSummaryEnabled() ? "Disable paste summary" : "Enable paste summary",
        category: "System",
        run: () => {
          setPasteSummaryEnabled((prev) => {
            const next = !prev
            kv.set("paste_summary_enabled", next)
            return next
          })
          dialog.clear()
        },
      },
      {
        name: "sidebar.toggle",
        title: "Toggle sidebar",
        category: "Session",
        run: () => {
          toggleSidebar()
          dialog.clear()
        },
      },
      {
        name: "app.toggle.session_directory_filter",
        title: kv.get("session_directory_filter_enabled", true)
          ? "Disable session directory filtering"
          : "Enable session directory filtering",
        category: "System",
        run: async () => {
          kv.set("session_directory_filter_enabled", !kv.get("session_directory_filter_enabled", true))
          await sync.session.refresh()
          dialog.clear()
        },
      },
    ].map((command) => ({
      namespace: "palette",
      ...command,
    })),
  )

  useBindings(() => ({
    commands: appCommands(),
  }))

  useBindings(() => ({
    enabled: command.matcher,
    bindings: tuiConfig.keybinds.gather("app", appBindingCommands),
  }))

  useBindings(() => ({
    enabled: () => AppExit.enabled(command.matcher.get(), promptRef.current),
    bindings: tuiConfig.keybinds.gather("app_exit", ["app.exit"]),
  }))

  // Global interrupt. The prompt-owned escape binding disappeared with the
  // prompt itself (Files/Editor screens, sidebar-only tabs) and was disabled
  // whenever the server reported the session idle — the exact state an orphaned
  // tool part leaves behind. Keep the double-press, but bind it at the app
  // shell so it works on every screen and can settle a stuck idle session.
  const [interruptArmed, setInterruptArmed] = createSignal(false)
  let interruptTimer: ReturnType<typeof setTimeout> | undefined
  useBindings(() => ({
    enabled: command.matcher,
    bindings: [
      {
        key: "escape",
        desc: "Interrupt the current session (press twice)",
        group: "Session",
        cmd: () => {
          const sessionID = route.data.type === "session" ? route.data.sessionID : undefined
          if (!sessionID) return
          if (!interruptArmed()) {
            setInterruptArmed(true)
            toast.show({ variant: "info", message: t("status.interruptAgain") })
            interruptTimer = setTimeout(() => setInterruptArmed(false), 5000)
            return
          }
          if (interruptTimer) clearTimeout(interruptTimer)
          setInterruptArmed(false)
          void sdk.client.session
            .abort({ sessionID }, { signal: turnAbortSignal() })
            .then(() => toast.show({ variant: "success", message: t("status.interruptStopped") }))
            .catch((error: unknown) =>
              toast.show({
                variant: "error",
                message: isTurnAbortTimeout(error)
                  ? t("status.interruptTimeout")
                  : error instanceof Error
                    ? error.message
                    : t("status.interruptFailed"),
              }),
            )
        },
      },
    ],
  }))

  NoCowboyApp.init()

  event.on(TuiEvent.CommandExecute.type, (evt) => {
    command.run(evt.properties.command)
  })

  event.on(TuiEvent.ToastShow.type, (evt) => {
    toast.show({
      title: evt.properties.title,
      message: evt.properties.message,
      variant: evt.properties.variant,
      duration: evt.properties.duration,
    })
  })

  event.on(TuiEvent.SessionSelect.type, (evt) => {
    route.navigate({
      type: "session",
      sessionID: evt.properties.sessionID,
    })
  })

  event.onSync("session.deleted.1", (evt) => {
    if (route.data.type === "session" && route.data.sessionID === evt.data.sessionID) {
      route.navigate({ type: "home" })
      toast.show({
        variant: "info",
        message: "The current session was deleted",
      })
    }
  })

  event.on("session.error", (evt) => {
    const error = evt.properties.error
    if (error && typeof error === "object" && error.name === "MessageAbortedError") return
    if (NoCowboyApp.handleSessionError(error, toast)) return

    const message = errorMessage(error)

    toast.show({
      variant: "error",
      message,
      duration: 5000,
    })
  })

  event.on("installation.update-available", async (evt) => {
    const version = evt.properties.version

    const skipped = kv.get("skipped_version")
    if (skipped && !semver.gt(version, skipped)) return

    const choice = await DialogConfirm.show(
      dialog,
      `Update Available`,
      `A new release v${version} is available. Would you like to update now?`,
      "skip",
    )

    if (choice === false) {
      kv.set("skipped_version", version)
      return
    }

    if (choice !== true) return

    toast.show({
      variant: "info",
      message: t("app.updating", { version }),
      duration: 30000,
    })

    const result = await sdk.client.global.upgrade({ target: version })

    if (result.error || !result.data?.success) {
      toast.show({
        variant: "error",
        title: "Update Failed",
        message: "Update failed",
        duration: 10000,
      })
      return
    }

    await DialogAlert.show(
      dialog,
      "Update Complete",
      `Successfully updated to ${NoCowboyApp.APP_NAME} v${result.data.version}. Please restart the application.`,
    )

    void exit()
  })

  const plugin = createMemo(() => {
    if (!ready()) return
    if (route.data.type !== "plugin") return
    const render = routeView(route.data.id)
    if (!render) return <PluginRouteMissing id={route.data.id} onHome={() => route.navigate({ type: "home" })} />
    return render({ params: route.data.data })
  })

  const sidebarSessionID = createMemo(() => {
    if (route.data.type === "session") return route.data.sessionID
    return sync.data.session.find((s) => !s.parentID)?.id ?? ""
  })

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background}
      onMouseDown={(evt) => {
        if (!Flag.NOCOWBOY_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
        if (evt.button !== MouseButton.RIGHT) return

        if (!Selection.copy(renderer, toast)) return
        evt.preventDefault()
        evt.stopPropagation()
      }}
      onMouseUp={() => {
        if (Flag.NOCOWBOY_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) {
          renderer.clearSelection()
          return
        }
        Selection.copy(renderer, toast)
      }}
    >
      <Show when={Flag.NOCOWBOY_SHOW_TTFD}>
        <TimeToFirstDraw />
      </Show>
      <Show when={ready()}>
        <PerfReadyMarker />
        <box flexGrow={1} minHeight={0} flexDirection="column">
          <ScreenProvider>
            <WorkbenchProvider>
            <TopBar />
            <box
              ref={(node: any) => (resizeRow = node)}
              flexGrow={1}
              minHeight={0}
              flexDirection="row"
              onMouseDrag={(event: any) => {
                event?.preventDefault?.()
                resize.dragTo(event.x)
              }}
              onMouseMove={(event: any) => {
                event?.preventDefault?.()
                resize.dragTo(event.x)
              }}
              onMouseUp={() => resize.end()}
              onMouseDragEnd={() => resize.end()}
              onMouseOut={(event: any) => {
                if (!resizeRow) return
                const inside =
                  event.x >= resizeRow.x &&
                  event.x < resizeRow.x + resizeRow.width &&
                  event.y >= resizeRow.y &&
                  event.y < resizeRow.y + resizeRow.height
                if (!inside) resize.end()
              }}
            >
              <box flexGrow={1} minHeight={0} flexDirection="column">
                <Switch
                  fallback={
                    <box flexGrow={1} alignItems="center" justifyContent="center">
                      <text fg={useTheme().theme.textMuted}>
                        {t("screen.placeholder", {
                          name: t(SCREEN_LABEL_KEYS[useScreen().screen() as ScreenKey] as Parameters<typeof t>[0]),
                        })}
                      </text>
                    </box>
                  }
                >
                  <Match when={useScreen().screen() === "chat"}>
                    <Switch>
                      <Match when={route.data.type === "home"}>
                        <Home />
                      </Match>
                      <Match when={route.data.type === "session"}>
                        <Session />
                      </Match>
                    </Switch>
                    {plugin()}
                  </Match>
                  {/* Files and Editor are dedicated screens: inspecting a file
                      never hijacks the Chat tab, so the conversation keeps its
                      history and scroll position. */}
                  <Match when={useScreen().screen() === "files"}>
                    <FilesScreen />
                  </Match>
                  <Match when={useScreen().screen() === "edit"}>
                    <EditorScreen />
                  </Match>
                  <Match when={useScreen().screen() === "git"}>
                    <ExternalToolScreen screen="git" />
                  </Match>
                  <Match when={useScreen().screen() === "db"}>
                    <ExternalToolScreen screen="db" />
                  </Match>
                  <Match when={useScreen().screen() === "api"}>
                    <ExternalToolScreen screen="api" />
                  </Match>
                </Switch>
              </box>
              <Show when={sidebarOpen() && (useScreen().screen() !== "chat" || route.data.type !== "session") && dimensions().width > 120}>
                <SidebarDivider />
                <Sidebar sessionID={sidebarSessionID()} />
              </Show>
            </box>
            <BottomBar />
            <Show when={sidebarOpen() && (useScreen().screen() !== "chat" || route.data.type !== "session") && dimensions().width <= 120}>
              <box
                width={dimensions().width}
                height={dimensions().height}
                position="absolute"
                zIndex={3000}
                alignItems="flex-end"
                backgroundColor={RGBA.fromInts(0, 0, 0, 70)}
                onMouseUp={() => {
                  renderer.clearSelection()
                  toggleSidebar()
                }}
              >
                <box
                  onMouseUp={(e: any) => {
                    renderer.clearSelection()
                    e?.stopPropagation?.()
                  }}
                  backgroundColor={theme.backgroundPanel}
                  width={sidebarWidth()}
                  height="100%" />
              </box>
            </Show>
            </WorkbenchProvider>
          </ScreenProvider>
        </box>
        <TuiPluginRuntime.Slot name="app" />
      </Show>
      <StartupLoading ready={ready} />
    </box>
  )
}

/**
 * Emits the perf-ready marker on the first renderer frame after the ready
 * subtree mounts. Living inside `<Show when={ready()}>` guarantees the marker
 * cannot fire on the loading frame: the component does not exist until the
 * usable app tree is rendered.
 */
function PerfReadyMarker() {
  const renderer = useRenderer()
  onMount(() => {
    renderer.once(CliRenderEvents.FRAME, (event: { frameId?: number }) => {
      emitReadyMarker({
        t_ms: performance.now(),
        pid: process.pid,
        frame_id: event?.frameId,
      })
    })
  })
  return null
}

function tryUseRenderer() {
  try {
    return useRenderer()
  } catch {
    return undefined
  }
}

function tryUseTerminalDimensions() {
  try {
    return useTerminalDimensions()
  } catch {
    return undefined
  }
}

function ErrorComponent(props: {
  error: Error
  reset: () => void
  onBeforeExit?: () => Promise<void>
  onExit: () => Promise<void>
  mode?: "dark" | "light"
}) {
  const term = tryUseTerminalDimensions()
  const renderer = tryUseRenderer()

  const height = () => term?.().height ?? process.stdout.rows ?? 24

  const handleExit = async () => {
    await props.onBeforeExit?.()
    renderer?.setTerminalTitle("")
    renderer?.destroy()
    win32FlushInputBuffer()
    resetTerminalState()
    await props.onExit()
  }

  try {
    useKeyboard((evt) => {
      if (evt.ctrl && evt.name === "c") {
        handleExit()
      }
    })
  } catch {
    // Keyboard handler unavailable — renderer context may be missing.
    // Ctrl+C will still work via the default signal handler.
  }

  const [copied, setCopied] = createSignal(false)

  const issueURL = new URL("https://github.com/ldco/nocowboy/issues/new?template=bug-report.yml")

  // Choose safe fallback colors per mode since theme context may not be available
  const isLight = props.mode === "light"
  const colors = {
    bg: isLight ? "#ffffff" : "#0a0a0a",
    text: isLight ? "#1a1a1a" : "#eeeeee",
    muted: isLight ? "#8a8a8a" : "#808080",
    primary: isLight ? "#3b7dd8" : "#fab283",
  }

  if (props.error.message) {
    issueURL.searchParams.set("title", `opentui: fatal: ${props.error.message}`)
  }

  if (props.error.stack) {
    issueURL.searchParams.set(
      "description",
      "```\n" + props.error.stack.substring(0, 6000 - issueURL.toString().length) + "...\n```",
    )
  }

  issueURL.searchParams.set("nocowboy-version", InstallationVersion)

  const copyIssueURL = () => {
    Clipboard.copy(issueURL.toString()).then(() => {
      setCopied(true)
    })
  }

  return (
    <box flexDirection="column" gap={1} backgroundColor={colors.bg}>
      <box flexDirection="row" gap={1} alignItems="center">
        <text attributes={TextAttributes.BOLD} fg={colors.text}>
          Please report an issue.
        </text>
        <box onMouseUp={copyIssueURL} backgroundColor={colors.primary} padding={1}>
          <text attributes={TextAttributes.BOLD} fg={colors.bg}>
            Copy issue URL (exception info pre-filled)
          </text>
        </box>
        {copied() && <text fg={colors.muted}>{t("common.copied")}</text>}
      </box>
      <box flexDirection="row" gap={2} alignItems="center">
        <text fg={colors.text}>{t("error.fatal")}</text>
        <box onMouseUp={props.reset} backgroundColor={colors.primary} padding={1}>
          <text fg={colors.bg}>{t("error.resetTui")}</text>
        </box>
        <box onMouseUp={handleExit} backgroundColor={colors.primary} padding={1}>
          <text fg={colors.bg}>{t("error.exit")}</text>
        </box>
      </box>
      <scrollbox height={Math.floor(height() * 0.7)}>
        <text fg={colors.muted}>{props.error.stack}</text>
      </scrollbox>
      <text fg={colors.text}>{props.error.message}</text>
    </box>
  )
}
