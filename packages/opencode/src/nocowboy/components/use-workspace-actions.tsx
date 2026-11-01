import { createEffect, createSignal, onCleanup } from "solid-js"
import { useProject } from "@tui/context/project"
import { useSDK } from "@tui/context/sdk"
import {
  NO_WORKSPACE_ACTIONS,
  hasBacklogInbox,
  hasUnfinishedRoadmap,
  type WorkspaceActions,
} from "./workspace-actions"

/** How often the toolbar re-reads roadmap/backlog/git state, in ms. */
const REFRESH_MS = 3000

/**
 * Availability of the contextual toolbar actions, read through the file API so
 * it is correct for the workspace the server is bound to (including an attached
 * or remote server — the TUI does not assume local filesystem access).
 *
 * The state is polled: a human edits `docs/backlog/` and `docs/roadmap.json`
 * outside the TUI (a file manager, an editor, git), so there is no event to
 * subscribe to. Three small reads every few seconds are cheap, and the toolbar
 * also refreshes explicitly after each action.
 *
 * A failed read keeps the last known value for that source instead of hiding
 * every button until the next poll: a transient server hiccup must not make the
 * toolbar flash empty.
 */
export function useWorkspaceActions() {
  const sdk = useSDK()
  const project = useProject()
  const [actions, setActions] = createSignal<WorkspaceActions>(NO_WORKSPACE_ACTIONS)

  // `/` is the server's sentinel for "not a git repository"; treating it as a
  // path would bind every file-API call to the filesystem root.
  const directory = () => {
    const paths = project.instance.path()
    return paths.worktree && paths.worktree !== "/" ? paths.worktree : paths.directory
  }

  const refresh = async () => {
    const dir = directory()
    if (!dir) return
    const [roadmap, backlog, status] = await Promise.all([
      sdk.client.file.read({ directory: dir, path: "docs/roadmap.json" }).catch(() => undefined),
      sdk.client.file.list({ directory: dir, path: "docs/backlog" }).catch(() => undefined),
      sdk.client.file.status({ directory: dir }).catch(() => undefined),
    ])
    if (!roadmap && !backlog && !status) return

    const previous = actions()
    const roadmapText = roadmap?.data?.type === "text" ? roadmap.data.content : undefined
    setActions({
      commit: status ? (status.data?.length ?? 0) > 0 : previous.commit,
      importBacklog: backlog ? hasBacklogInbox(backlog.data) : previous.importBacklog,
      finishRoadmap: roadmap ? hasUnfinishedRoadmap(roadmapText) : previous.finishRoadmap,
    })
  }

  createEffect(() => {
    // Re-read when the workspace path changes; polling covers edits elsewhere.
    directory()
    void refresh()
    const timer = setInterval(() => void refresh(), REFRESH_MS)
    onCleanup(() => clearInterval(timer))
  })

  return { actions, refresh }
}
