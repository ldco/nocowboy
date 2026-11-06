/**
 * Availability of the one-click workspace actions (the prompt toolbar).
 *
 * The toolbar is contextual: a button that cannot do anything is not shown.
 * These decisions are pure so they are testable without a TUI or a server:
 *  - "finish roadmap" needs at least one non-terminal feature in
 *    docs/roadmap.json (work to run), or at least one terminal feature in it
 *    (the command archives it into docs/roadmap-finished.json on start, so
 *    a project whose finished work still sits in roadmap.json gets the
 *    two-file layout from this button);
 *  - "import backlog" needs at least one inbox file in docs/backlog/ or in one
 *    of its release folders (`docs/backlog/1.8.6/`); README is the folder
 *    legend, not an idea;
 *  - "commit clean" needs a dirty working tree.
 *
 * The UI fetches the raw inputs (roadmap JSON text, backlog listing, git
 * status) through the file API and feeds them here.
 */
import { TERMINAL_STATUSES } from "@/nocowboy/roadmap/status"
import { isReleaseFolderName, type BacklogImportScope } from "@/nocowboy/roadmap/backlog-scope"

export type WorkspaceActions = {
  /** There are uncommitted changes to commit. */
  commit: boolean
  /** docs/backlog has at least one idea file to import. */
  importBacklog: boolean
  /** docs/roadmap.json has work to run, or finished work to archive. */
  finishRoadmap: boolean
}

const NONE: WorkspaceActions = { commit: false, importBacklog: false, finishRoadmap: false }

export const BACKLOG_ARCHIVE_DIRS = ["working", "finished"]

export type BacklogNode = { name: string; type: string; path?: string }

export type BacklogListing = {
  /** Loose idea files in the inbox root. */
  files: string[]
  /** Release folders that contain at least one idea. */
  directories: Array<{ name: string; files: string[] }>
}

/** The units the import dialog offers; a single unit skips the dialog. */
export type BacklogImportChoice =
  | { kind: "all"; files: number; folders: number }
  | { kind: "files"; files: number }
  | { kind: "dir"; name: string; files: number }

/** `.md` file that is an idea, not the folder legend. */
export function isIdeaNode(node: BacklogNode): boolean {
  return node.type === "file" && /\.md$/i.test(node.name) && !/^readme\.md$/i.test(node.name)
}

/**
 * Is there anything to import? A root idea file OR a release folder with ideas.
 * A folder-only inbox (`docs/backlog/2.0.0/`) used to report "nothing to
 * import" because this check looked at root files only; the toolbar now feeds
 * the structured listing, where a folder carries its own file count.
 */
export function hasBacklogWork(listing: BacklogListing | undefined): boolean {
  if (!listing) return false
  return listing.files.length > 0 || listing.directories.length > 0
}

/**
 * Structure the flat `file.list` result into the units a human can import:
 * the loose root files, and each release folder with its own files. A folder
 * whose name is not a version is scratch space and never becomes a choice.
 */
export function buildBacklogListing(
  top: ReadonlyArray<BacklogNode>,
  groups: ReadonlyArray<{ path: string; nodes: ReadonlyArray<BacklogNode> }>,
): BacklogListing {
  const files = top.filter(isIdeaNode).map((node) => node.name)
  const directories = backlogGroupDirectories(top)
    .filter((dir) => isReleaseFolderName(dir.split("/").pop() ?? dir))
    .map((dir) => {
      const name = dir.split("/").pop() ?? dir
      const group = groups.find((entry) => entry.path === dir)
      return { name, files: (group?.nodes ?? []).filter(isIdeaNode).map((node) => node.name) }
    })
    .filter((dir) => dir.files.length > 0)
  return { files, directories }
}

/**
 * The choices for the import dialog. One unit means there is nothing to ask:
 * `autoBacklogScope` returns it and the button imports directly.
 */
export function backlogImportChoices(listing: BacklogListing): BacklogImportChoice[] {
  const files = listing.files.length
  const directories = listing.directories.filter((dir) => dir.files.length > 0)
  if (files === 0 && directories.length === 0) return []
  if (files > 0 && directories.length === 0) return [{ kind: "files", files }]
  if (files === 0 && directories.length === 1) {
    const [only] = directories
    return [{ kind: "dir", name: only!.name, files: only!.files.length }]
  }
  const choices: BacklogImportChoice[] = [{ kind: "all", files, folders: directories.length }]
  if (files > 0) choices.push({ kind: "files", files })
  for (const dir of directories) choices.push({ kind: "dir", name: dir.name, files: dir.files.length })
  return choices
}

/** Convert a dialog choice into the scope the import RPC understands. */
export function choiceScope(choice: BacklogImportChoice): BacklogImportScope {
  switch (choice.kind) {
    case "files":
      return { kind: "files" }
    case "dir":
      return { kind: "dir", name: choice.name }
    default:
      return { kind: "all" }
  }
}

/** The only choice, when the inbox has exactly one importable unit. */
export function autoBacklogScope(listing: BacklogListing): BacklogImportScope | undefined {
  const choices = backlogImportChoices(listing)
  if (choices.length !== 1) return undefined
  return choiceScope(choices[0]!)
}

/**
 * Release folders whose contents the toolbar must read before it can answer
 * "is there anything to import?". `working/` and `finished/` are archives;
 * hidden folders are tooling scratch space.
 */
export function backlogGroupDirectories(
  nodes: ReadonlyArray<{ name: string; type: string; path?: string }> | undefined,
): string[] {
  if (!nodes) return []
  return nodes
    .filter(
      (node) =>
        node.type === "directory" && !BACKLOG_ARCHIVE_DIRS.includes(node.name) && !node.name.startsWith("."),
    )
    .map((node) => node.path ?? `docs/backlog/${node.name}`)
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

/** True when the roadmap JSON parses and holds at least one terminal feature. */
export function hasTerminalFeatures(json: string | undefined): boolean {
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
    return TERMINAL_STATUSES.has(String(status))
  })
}

export function computeWorkspaceActions(input: {
  roadmap: string | undefined
  backlog: BacklogListing | undefined
  dirty: boolean
}): WorkspaceActions {
  return {
    commit: input.dirty,
    importBacklog: hasBacklogWork(input.backlog),
    // A done-only roadmap has nothing to run, but /roadmap archives its
    // finished work into docs/roadmap-finished.json before answering, so the
    // button must stay available for that one transition.
    finishRoadmap: hasUnfinishedRoadmap(input.roadmap) || hasTerminalFeatures(input.roadmap),
  }
}

export const NO_WORKSPACE_ACTIONS = NONE
