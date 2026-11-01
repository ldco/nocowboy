/**
 * Availability of the one-click workspace actions (the prompt toolbar).
 *
 * The toolbar is contextual: a button that cannot do anything is not shown.
 * These decisions are pure so they are testable without a TUI or a server:
 *  - "finish roadmap" needs at least one non-terminal feature in
 *    docs/roadmap.json (otherwise there is nothing to finish);
 *  - "import backlog" needs at least one inbox file in docs/backlog/
 *    (README is the folder legend, not an idea);
 *  - "commit clean" needs a dirty working tree.
 *
 * The UI fetches the raw inputs (roadmap JSON text, backlog listing, git
 * status) through the file API and feeds them here.
 */
import { TERMINAL_STATUSES } from "@/nocowboy/roadmap/status"

export type WorkspaceActions = {
  /** There are uncommitted changes to commit. */
  commit: boolean
  /** docs/backlog has at least one idea file to import. */
  importBacklog: boolean
  /** docs/roadmap.json has at least one feature that is not done/abandoned. */
  finishRoadmap: boolean
}

const NONE: WorkspaceActions = { commit: false, importBacklog: false, finishRoadmap: false }

/** Backlog inbox: `.md` files directly in the folder, README excluded. */
export function hasBacklogInbox(nodes: ReadonlyArray<{ name: string; type: string }> | undefined): boolean {
  if (!nodes) return false
  return nodes.some((node) => node.type === "file" && node.name.endsWith(".md") && node.name !== "README.md")
}

/** True when the roadmap JSON parses and holds a feature that is not terminal. */
export function hasUnfinishedRoadmap(json: string | undefined): boolean {
  if (!json) return false
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return false
  }
  const features = (data as { features?: unknown })?.features
  if (!Array.isArray(features)) return false
  return features.some((feature) => {
    const status = (feature as { status?: unknown })?.status
    return !TERMINAL_STATUSES.has(String(status))
  })
}

export function computeWorkspaceActions(input: {
  roadmap: string | undefined
  backlog: ReadonlyArray<{ name: string; type: string }> | undefined
  dirty: boolean
}): WorkspaceActions {
  return {
    commit: input.dirty,
    importBacklog: hasBacklogInbox(input.backlog),
    finishRoadmap: hasUnfinishedRoadmap(input.roadmap),
  }
}

export const NO_WORKSPACE_ACTIONS = NONE
