/**
 * Workbench — the Editor tab's state, shared by every screen that can open a
 * file.
 *
 * The Files tab, the changed-files list and the roadmap rows all route a click
 * here instead of dumping the file into the Chat tab: `openFile` loads the
 * content and the caller switches to the Editor screen. The context also owns
 * the editor scroll offset so leaving the Editor for Chat and coming back
 * restores the same position — the tab switch never destroys the user's place.
 *
 * One file has three views, not three windows: `mode` is `view` (read),
 * `diff` (working-tree change) or `edit` (write back). `origin` records where
 * the file came from (a roadmap ticket), so the Editor can show metadata and
 * offer the create action for a ticket that does not exist yet.
 */
import { createContext, createSignal, useContext, type Accessor, type ParentProps } from "solid-js"
import { useSDK } from "@tui/context/sdk"
import { useProject } from "@tui/context/project"

export type FileMode = "view" | "diff" | "edit"

export type FileOrigin = {
  kind: "ticket"
  id: string
  title?: string
  status?: string
  agent?: string
  created?: string
  updated?: string
  /** The ticket file does not exist yet; offer the create action. */
  missing?: boolean
}

export type OpenFile = {
  path: string
  /** UTF-8 text; empty for a binary file. */
  content: string
  type: "text" | "binary"
  /** Number of lines in `content` (0 for binary). */
  lines: number
  mode: FileMode
  origin?: FileOrigin
  /** Unified diff when mode is `diff` (or when the file has changes). */
  diff?: string
  /** The user asked for a diff, but the working tree has none. */
  diffMissing?: boolean
}

export type OpenFileOptions = {
  mode?: FileMode
  origin?: FileOrigin
}

export interface Workbench {
  file: Accessor<OpenFile | undefined>
  path: Accessor<string | undefined>
  loading: Accessor<boolean>
  error: Accessor<string | undefined>
  mode: Accessor<FileMode>
  origin: Accessor<FileOrigin | undefined>
  /** Unsaved textarea content; `undefined` until the user types. */
  draft: Accessor<string | undefined>
  /** True when the draft differs from what is on disk. */
  dirty: Accessor<boolean>
  /** Last editor scroll offset; survives an Editor unmount. */
  scrollTop: Accessor<number>
  setScrollTop(top: number): void
  setDraft(value: string | undefined): void
  openFile(path: string, options?: OpenFileOptions): Promise<void>
  setMode(mode: FileMode): Promise<void>
  /** Re-read the current file from disk, keeping the mode and origin. */
  reload(): Promise<void>
  closeFile(): void
}

const WorkbenchContext = createContext<Workbench>()

type VcsEntry = { file: string; patch?: string }

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "")
}

/** `vcs.diff` reports project-wide paths; match after normalising the prefix. */
function findPatch(entries: readonly VcsEntry[], target: string): string | undefined {
  const wanted = normalizePath(target)
  for (const entry of entries) {
    const file = normalizePath(entry.file)
    if (file === wanted || file.endsWith(`/${wanted}`) || wanted.endsWith(`/${file}`)) {
      if (entry.patch?.trim()) return entry.patch
    }
  }
  return undefined
}

export function WorkbenchProvider(props: ParentProps) {
  const sdk = useSDK()
  const project = useProject()

  const [file, setFile] = createSignal<OpenFile>()
  const [path, setPath] = createSignal<string>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [scrollTop, setScrollTop] = createSignal(0)
  const [draft, setDraft] = createSignal<string>()
  // A slow read for a previously clicked file must never overwrite the file the
  // user clicked last.
  let generation = 0

  const mode = () => file()?.mode ?? "view"
  const origin = () => file()?.origin
  const dirty = () => {
    const value = draft()
    if (value === undefined) return false
    return value !== (file()?.content ?? "")
  }

  async function openFile(next: string, options: OpenFileOptions = {}) {
    const id = ++generation
    const requested = options.mode ?? "view"
    setPath(next)
    setFile(undefined)
    setError(undefined)
    setLoading(true)
    setScrollTop(0)
    setDraft(undefined)

    const directory = project.instance.directory()
    const result = await sdk.client.file
      .read({ path: next, directory }, { throwOnError: false })
      .catch((cause: unknown) => ({ error: cause }))

    if (id !== generation) return

    const data = (result as { data?: { type?: string; content?: string; diff?: string } }).data
    if ((result as { error?: unknown }).error || !data) {
      setError(next)
      setLoading(false)
      return
    }
    if (data.type === "binary") {
      setFile({
        path: next,
        content: "",
        type: "binary",
        lines: 0,
        // A binary file has no diff to show: the notice lives in view mode.
        mode: "view",
        origin: options.origin,
      })
      setLoading(false)
      return
    }

    const content = data.content ?? ""
    let diff = data.diff
    let resolved = requested
    let diffMissing = false

    // `read` already carries the working-tree patch for a tracked file. Only
    // ask the project-wide diff when the reader had nothing (e.g. an untracked
    // file), then fall back to `view` instead of rendering an empty diff.
    if (requested === "diff" && !diff?.trim()) {
      const status = await sdk.client.vcs
        .diff({ mode: "git", directory }, { throwOnError: false })
        .catch(() => undefined)
      if (id !== generation) return
      diff = findPatch(((status as { data?: VcsEntry[] }).data ?? []) as VcsEntry[], next)
      if (!diff) {
        resolved = "view"
        diffMissing = true
      }
    }

    setFile({
      path: next,
      content,
      type: "text",
      lines: content.length === 0 ? 0 : content.split("\n").length,
      mode: resolved,
      origin: options.origin,
      ...(diff ? { diff } : {}),
      ...(diffMissing ? { diffMissing } : {}),
    })
    setLoading(false)
  }

  async function setMode(next: FileMode) {
    const current = file()
    if (!current || current.mode === next) return
    // A diff may exist even when the Content reader did not include it; reload
    // in the requested mode so the toolbar never opens an empty body.
    if (next === "diff" && !current.diff?.trim()) {
      await openFile(current.path, { mode: "diff", origin: current.origin })
      return
    }
    setScrollTop(0)
    setFile({ ...current, mode: next })
  }

  async function reload() {
    const current = file()
    if (!current) return
    await openFile(current.path, { mode: current.mode, origin: current.origin })
  }

  function closeFile() {
    generation++
    setFile(undefined)
    setPath(undefined)
    setError(undefined)
    setLoading(false)
    setScrollTop(0)
    setDraft(undefined)
  }

  return (
    <WorkbenchContext.Provider
      value={{
        file,
        path,
        loading,
        error,
        mode,
        origin,
        draft,
        dirty,
        scrollTop,
        setScrollTop,
        setDraft,
        openFile,
        setMode,
        reload,
        closeFile,
      }}
    >
      {props.children}
    </WorkbenchContext.Provider>
  )
}

export function useWorkbench(): Workbench {
  const context = useContext(WorkbenchContext)
  if (!context) throw new Error("Workbench context must be used within a WorkbenchProvider")
  return context
}

/** Standalone widgets (sidebar tests) render without the app shell. */
export function useWorkbenchOptional(): Workbench | undefined {
  return useContext(WorkbenchContext)
}
