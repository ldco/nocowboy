import { createEffect, createSignal, Match, on, Show, Switch } from "solid-js"
import type { ColorInput } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { useToast } from "@tui/ui/toast"
import { useRoute } from "@tui/context/route"
import { useSDK } from "@tui/context/sdk"
import { useSync } from "@tui/context/sync"
import { useLocal } from "@tui/context/local"
import { useDialog } from "@tui/ui/dialog"
import { p } from "@tui/context/i18n"
import { createAutopilotSessionFromLocal, launchAutopilot } from "@/nocowboy/cli/cmd/tui/component/autopilot-row"
import { formatBacklogImportRequest } from "@/nocowboy/roadmap/backlog-scope"
import { issueBacklogImportApproval } from "@/nocowboy/roadmap/backlog-import-guard"
import { openBacklogImportDialog } from "./dialog-backlog-import"
import { cancelRun, isRunActive, resumeCommand, stopCommand } from "./run-control"
import { IconButton } from "./icon-button"
import { useWorkspaceActions } from "./use-workspace-actions"
import { YoloButton } from "./yolo-button"
import { icons } from "@/nocowboy/icons"

type LaunchCommand = "workspace.import-backlog" | "commit-clean" | "roadmap" | "autopilot"

/**
 * A one-click launcher that is also its own cancel button.
 *
 * While the command round trip is in flight the glyph becomes a stop square.
 * Abort is sent first (cancelRun), and only a roadmap start clears its goal
 * afterwards — an import or a commit has nothing to clear, and a paused goal
 * (a different, older run) is never touched by a stop.
 */
function LaunchButton(props: {
  icon: string
  hint: string
  fg?: ColorInput
  command: LaunchCommand
  arguments?: string
  /**
   * Resolve the command arguments before the run starts (the backlog import
   * asks which part of the inbox to move). Returning `undefined` cancels the
   * launch — the dialog was dismissed without a choice.
   */
  prepare?: () => Promise<string | undefined>
  successMessage?: string
  sessionID: string | undefined
  createSession: () => Promise<string | undefined>
  /** The session is mid-turn: staging/committing now would race the worker. */
  disabled?: boolean
  /** Why the action is unavailable — shown on hover instead of the action hint. */
  disabledHint?: string
  onDone?: () => void
}) {
  const { theme } = useTheme()
  const toast = useToast()
  const sdk = useSDK()
  const [pending, setPending] = createSignal(false)
  let cancelled = false
  let target: string | undefined
  let inflight: Promise<string | undefined> | undefined

  const cancel = async () => {
    cancelled = true
    const cancelledID = await cancelRun({
      sessionID: target,
      inflight,
      resolveSession: () => target,
      abort: (sessionID) => sdk.client.session.abort({ sessionID }),
      clear:
        props.command === "roadmap"
          ? (sessionID) => sdk.client.session.command({ sessionID, command: "roadmap", arguments: "stop" })
          : undefined,
    })
    if (target === cancelledID) target = undefined
    props.onDone?.()
  }

  const run = async () => {
    if (pending()) return void cancel()
    let args = props.arguments
    if (props.prepare) {
      const prepared = await props.prepare()
      if (prepared === undefined) return
      args = prepared
    }
    cancelled = false
    setPending(true)
    try {
      inflight = launchAutopilot({
        sdk,
        toast,
        command: props.command,
        arguments: args,
        sessionID: props.sessionID,
        successMessage: props.successMessage,
        onSession: (id) => (target = id),
        isCancelled: () => cancelled,
        createSession: props.createSession,
      })
      await inflight
    } finally {
      setPending(false)
      inflight = undefined
      if (!cancelled) target = undefined
      props.onDone?.()
    }
  }

  return (
    <IconButton
      icon={pending() ? icons.stopSquare : props.icon}
      hint={pending() ? p("Stop the run now") : props.hint}
      fg={pending() ? theme.error : (props.fg ?? theme.textMuted)}
      // A pending launch must stay cancellable even if the session went busy
      // mid-request; only the idle action needs the busy guard.
      disabled={props.disabled === true && !pending()}
      disabledHint={props.disabledHint}
      onPress={() => void run()}
    />
  )
}

/**
 * The single run control: it is whichever of start / resume / stop makes sense
 * for the session right now. There is no separate "autopilot" toggle — starting
 * a roadmap IS the unattended run, and the mode for a custom goal is armed with
 * `/autopilot`; a paused goal is resumed from here, and a live one is stopped.
 */
function RunControl(props: {
  sessionID: string | undefined
  roadmapReady: boolean
  createSession: () => Promise<string | undefined>
  onDone?: () => void
}) {
  const { theme } = useTheme()
  const toast = useToast()
  const route = useRoute()
  const sdk = useSDK()
  const sync = useSync()

  const goal = () => (props.sessionID ? sync.data.goal[props.sessionID] : undefined)
  const status = () => (props.sessionID ? sync.data.session_status[props.sessionID] : undefined)
  const running = () => isRunActive(goal(), status())
  const paused = () => {
    const g = goal()
    return g !== undefined && !g.auto
  }

  // The mouse-up that navigated here must not be re-dispatched as a stop on the
  // fresh session (same guard as the old autopilot badge).
  const [navAt, setNavAt] = createSignal(0)
  createEffect(on(() => route.data, () => setNavAt(Date.now()), { defer: true }))
  const [stopping, setStopping] = createSignal(false)

  const stop = async () => {
    if (Date.now() - navAt() < 250 || stopping()) return
    const id = props.sessionID
    if (!id) return
    setStopping(true)
    const command = stopCommand(goal())
    // Abort first: "stop" must be felt immediately, not after goal bookkeeping.
    await sdk.client.session.abort({ sessionID: id }).catch(() => {})
    if (command) await sdk.client.session.command({ sessionID: id, command, arguments: "stop" }).catch(() => {})
    setStopping(false)
    props.onDone?.()
    toast.show({ message: p("Run stopped"), variant: "success" })
  }

  const resume = async () => {
    const id = props.sessionID
    const request = resumeCommand(goal())
    if (!id || !request) return
    const result = await sdk.client.session.command({
      sessionID: id,
      command: request.command,
      arguments: request.arguments,
    }).catch((error: unknown) => ({
      error: { data: { message: error instanceof Error ? error.message : String(error) } },
    }))
    if (result.error) {
      toast.show({ message: `Resume failed: ${result.error.data?.message ?? "unknown error"}`, variant: "error" })
      return
    }
    props.onDone?.()
    toast.show({ message: p("Run resumed"), variant: "success" })
  }

  return (
    <Switch>
      <Match when={running()}>
        <IconButton
          icon={icons.stopSquare}
          hint={p("Stop the run now")}
          fg={theme.error}
          disabled={stopping()}
          disabledHint={p("Stopping…")}
          onPress={() => void stop()}
        />
      </Match>
      <Match when={paused()}>
        <IconButton
          icon={icons.play}
          hint={goal()?.roadmap === true ? p("Resume the roadmap run") : p("Resume the autopilot run")}
          fg={theme.accent}
          onPress={() => void resume()}
        />
      </Match>
      <Match when={true}>
        <LaunchButton
          icon={icons.flag}
          hint={p("Finish the roadmap (unattended)")}
          fg={theme.accent}
          command="roadmap"
          sessionID={props.sessionID}
          createSession={props.createSession}
          // The start button is a permanent toolbar slot: when the roadmap is
          // finished it explains that instead of disappearing (a command that
          // vanishes is harder to find than a disabled one).
          disabled={!props.roadmapReady}
          disabledHint={p("No unfinished roadmap features in docs/roadmap.json")}
          onDone={props.onDone}
        />
      </Match>
    </Switch>
  )
}

/**
 * The nocowboy prompt-bar controls, shared by the home screen and a session so
 * the order and the icons can never drift apart again.
 *
 * Only actions that can do something are shown: a button that would find an
 * empty backlog or a finished roadmap is noise, not an action. The store is
 * re-read after every action and polled while the screen is open (humans edit
 * the backlog and roadmap files outside the TUI).
 */
export function NocowboyToolbar(props: { sessionID?: string }) {
  const { theme } = useTheme()
  const toast = useToast()
  const route = useRoute()
  const sdk = useSDK()
  const local = useLocal()
  const sync = useSync()
  const dialog = useDialog()
  const { actions, refresh, backlog } = useWorkspaceActions()

  // While a turn is running (the agent or a roadmap worker is writing files),
  // commit/import would race it and stage a half-written state. Stop stays
  // clickable — that is the whole point of the run control.
  const busy = () => (props.sessionID ? sync.data.session_status[props.sessionID]?.type === "busy" : false)

  const createSession = () =>
    createAutopilotSessionFromLocal({
      sdk,
      toast,
      currentAgent: () => local.agent.current(),
      currentModel: () => local.model.current(),
      currentVariant: () => local.model.variant.current(),
      navigate: (sessionID) => route.navigate({ type: "session", sessionID }),
    })

  /**
   * Ask what to import before launching — always. There is no "one unit, so
   * skip the dialog" shortcut: the answer to "what will move out of a human
   * inbox" must be a person's choice, and the approval minted here is what the
   * server accepts. A missing listing cancels instead of falling back to
   * "import everything"; dismissing returns `undefined`, which cancels.
   */
  const prepareImport = async (): Promise<string | undefined> => {
    let listing = backlog()
    if (!listing) {
      await refresh()
      listing = backlog()
    }
    if (!listing) return undefined

    return new Promise<string | undefined>((resolve) => {
      let settled = false
      const finish = (value?: string) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      openBacklogImportDialog({
        dialog,
        listing: listing!,
        onSelect: (scope) => finish(formatBacklogImportRequest(scope, issueBacklogImportApproval())),
        onDismiss: () => finish(undefined),
      })
    })
  }

  return (
    <box flexDirection="row" flexShrink={0}>
      <YoloButton />
      <LaunchButton
        icon={icons.commit}
        hint={p("Commit clean — stage all, generate a message, commit")}
        command="commit-clean"
        sessionID={props.sessionID}
        createSession={createSession}
        successMessage={p("Committed — see the chat for the SHA")}
        disabled={busy() || !actions().commit}
        disabledHint={!actions().commit ? p("Working tree is clean") : p("Wait for the current turn")}
        onDone={refresh}
      />
      <LaunchButton
        icon={icons.fileImport}
        hint={p("Add backlog files to the roadmap")}
        fg={theme.accent}
        command="workspace.import-backlog"
        prepare={prepareImport}
        sessionID={props.sessionID}
        createSession={createSession}
        successMessage={p("Backlog checked — see the chat for what was added")}
        disabled={busy() || !actions().importBacklog}
        disabledHint={
          !actions().importBacklog
            ? p("No backlog files — add .md files to docs/backlog")
            : p("Wait for the current turn")
        }
        onDone={refresh}
      />
      <RunControl
        sessionID={props.sessionID}
        roadmapReady={actions().finishRoadmap}
        createSession={createSession}
        onDone={refresh}
      />
    </box>
  )
}
