import { createEffect, createSignal, onCleanup } from "solid-js"
import { useProject } from "@tui/context/project"
import { useSDK } from "@tui/context/sdk"
import {
  NO_WORKSPACE_ACTIONS,
  backlogGroupDirectories,
  buildBacklogListing,
  hasUnfinishedRoadmap,
  type BacklogListing,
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
  const [backlog, setBacklog] = createSignal<BacklogListing | undefined>()

  // `/` is the server's sentinel for "not a git repository"; treating it as a
  // path would bind every file-API call to the filesystem root.
  const directory = () => {
    const paths = project.instance.path()
    return paths.worktree && paths.worktree !== "/" ? paths.worktree : paths.directory
  }

  /**
   * The backlog listing plus its release folders. `file.list` is one level
   * deep, so `docs/backlog/1.8.6/` is listed a second time — otherwise the
   * toolbar would claim there is nothing to import while a whole release sits
   * in a folder. The structured listing is what the import dialog offers.
   */
  const readBacklog = async (dir: string) => {
    const top = await sdk.client.file.list({ directory: dir, path: "docs/backlog" }).catch(() => undefined)
    if (!top) return undefined
    const nodes = top.data ?? []
    const groups = backlogGroupDirectories(nodes)
    const nested = await Promise.all(
      groups.map((path) => sdk.client.file.list({ directory: dir, path }).catch(() => undefined)),
    )
    return buildBacklogListing(
      nodes,
      groups.map((path, index) => ({ path, nodes: nested[index]?.data ?? [] })),
    )
  }

  const refresh = async () => {
    const dir = directory()
    if (!dir) return
    const [roadmap, listing, status] = await Promise.all([
      sdk.client.file.read({ directory: dir, path: "docs/roadmap.json" }).catch(() => undefined),
      readBacklog(dir),
      sdk.client.file.status({ directory: dir }).catch(() => undefined),
    ])
    if (!roadmap && !listing && !status) return

    const previous = actions()
    const roadmapText = roadmap?.data?.type === "text" ? roadmap.data.content : undefined
    if (listing) setBacklog(listing)
    setActions({
      commit: status ? (status.data?.length ?? 0) > 0 : previous.commit,
      importBacklog: listing
        ? listing.files.length > 0 || listing.directories.length > 0
        : previous.importBacklog,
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

  return { actions, refresh, backlog }
}
