/**
 * Workspace state of the prompt: the pending selection, the "creating" spinner
 * dots, the warp notice and the provider warning. Creating and warping both
 * talk to the server, so they live together with the signals they set.
 */

import { createEffect, createSignal, onCleanup } from "solid-js"
import { DialogProvider as DialogProviderConnect } from "@/nocowboy/cli/cmd/tui/component/dialog-provider"
import {
  confirmWorkspaceFileChanges,
  warpWorkspaceSession,
  type WorkspaceSelection,
} from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-create"
import type { PromptProps } from "./props"

type SDK = ReturnType<typeof import("@tui/context/sdk").useSDK>
type Project = ReturnType<typeof import("@tui/context/project").useProject>
type Sync = ReturnType<typeof import("@tui/context/sync").useSync>
type Dialog = ReturnType<typeof import("@tui/ui/dialog").useDialog>
type Toast = ReturnType<typeof import("@tui/ui/toast").useToast>

export function createPromptWorkspace(ctx: {
  props: PromptProps
  sdk: SDK
  project: Project
  sync: Sync
  dialog: Dialog
  toast: Toast
  onOpenWorkspaceSelect: unknown
}) {
  const { props, sdk, project, sync, dialog, toast } = ctx
  const [workspaceSelection, setWorkspaceSelection] = createSignal<WorkspaceSelection>()
  const [workspaceCreating, setWorkspaceCreating] = createSignal(false)
  const [workspaceCreatingDots, setWorkspaceCreatingDots] = createSignal(3)
  const [warpNotice, setWarpNotice] = createSignal<string>()

  function selectWorkspace(selection: WorkspaceSelection | undefined) {
    setWorkspaceSelection(selection)
  }

  function setCreatingWorkspace(creating: boolean) {
    setWorkspaceCreating(creating)
  }

  function showWarpNotice(name: string) {
    setWarpNotice(`Warped to ${name}`)
    setTimeout(() => setWarpNotice(undefined), 4000)
  }

  async function createWorkspace(selection: Extract<WorkspaceSelection, { type: "new" }>) {
    setCreatingWorkspace(true)
    const result = await sdk.client.experimental.workspace
      .create({ type: selection.workspaceType, branch: null })
      .catch(() => undefined)
    if (result == undefined || result.error || !result.data) {
      selectWorkspace(undefined)
      setCreatingWorkspace(false)
      toast.show({
        message: "Creating workspace failed",
        variant: "error",
      })
      return
    }

    await project.workspace.sync()
    const workspace = result.data
    selectWorkspace({
      type: "existing",
      workspaceID: workspace.id,
      workspaceType: workspace.type,
      workspaceName: workspace.name,
    })
    setCreatingWorkspace(false)
    return workspace
  }

  async function warpSession(selection: WorkspaceSelection) {
    if (!props.sessionID) {
      selectWorkspace(selection)
      dialog.clear()
      if (selection.type === "new") void createWorkspace(selection)
      return
    }
    const sourceWorkspaceID = project.workspace.current()
    const copyChanges = await confirmWorkspaceFileChanges({ dialog, sdk, sourceWorkspaceID })
    if (copyChanges === undefined) return
    selectWorkspace(selection)
    dialog.clear()

    const workspace =
      selection.type === "none"
        ? { id: null, name: "local project" }
        : selection.type === "existing"
          ? { id: selection.workspaceID, name: selection.workspaceName }
          : await createWorkspace(selection)
    if (!workspace) return

    const warped = await warpWorkspaceSession({
      dialog,
      sdk,
      sync,
      project,
      toast,
      sourceWorkspaceID,
      workspaceID: workspace.id,
      sessionID: props.sessionID,
      copyChanges,
    })
    if (warped) showWarpNotice(workspace.name)
  }

  createEffect(() => {
    if (!workspaceCreating()) {
      setWorkspaceCreatingDots(3)
      return
    }
    const timer = setInterval(() => setWorkspaceCreatingDots((dots) => (dots % 3) + 1), 1000)
    onCleanup(() => clearInterval(timer))
  })

  function promptModelWarning() {
    toast.show({
      variant: "warning",
      message: "Connect a provider to send prompts",
      duration: 3000,
    })
    if (sync.data.provider.length === 0) {
      dialog.replace(() => <DialogProviderConnect />)
    }
  }

  return {
    workspaceSelection,
    warpSession,
    workspaceCreating,
    workspaceCreatingDots,
    warpNotice,
    setWarpNotice,
    promptModelWarning,
    setCreatingWorkspace,
  }
}
