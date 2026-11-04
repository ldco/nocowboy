/**
 * Workbench — the Editor tab's state, shared by every screen that can open a
 * file.
 *
 * The Files tab and the changed-files sidebar both route a click here instead of
 * dumping the file into the Chat tab: `openFile` loads the content and the
 * caller switches to the Editor screen. The context also owns the editor scroll
 * offset so leaving the Editor for Chat and coming back restores the same
 * position — the tab switch never destroys the user's place.
 */
import { createContext, createSignal, useContext, type Accessor, type ParentProps } from "solid-js"
import { useSDK } from "@tui/context/sdk"
import { useProject } from "@tui/context/project"

export type OpenFile = {
  path: string
  /** UTF-8 text; empty for a binary file. */
  content: string
  type: "text" | "binary"
  /** Number of lines in `content` (0 for binary). */
  lines: number
}

export interface Workbench {
  file: Accessor<OpenFile | undefined>
  path: Accessor<string | undefined>
  loading: Accessor<boolean>
  error: Accessor<string | undefined>
  /** Last editor scroll offset; survives an Editor unmount. */
  scrollTop: Accessor<number>
  setScrollTop(top: number): void
  openFile(path: string): Promise<void>
  closeFile(): void
}

const WorkbenchContext = createContext<Workbench>()

export function WorkbenchProvider(props: ParentProps) {
  const sdk = useSDK()
  const project = useProject()

  const [file, setFile] = createSignal<OpenFile>()
  const [path, setPath] = createSignal<string>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [scrollTop, setScrollTop] = createSignal(0)
  // A slow read for a previously clicked file must never overwrite the file the
  // user clicked last.
  let generation = 0

  async function openFile(next: string) {
    const id = ++generation
    setPath(next)
    setFile(undefined)
    setError(undefined)
    setLoading(true)
    setScrollTop(0)

    const directory = project.instance.directory()
    const result = await sdk.client.file
      .read({ path: next, directory }, { throwOnError: false })
      .catch((cause: unknown) => ({ error: cause }))

    if (id !== generation) return

    const data = (result as { data?: { type?: string; content?: string } }).data
    if ((result as { error?: unknown }).error || !data) {
      setError(next)
    } else if (data.type === "binary") {
      setFile({ path: next, content: "", type: "binary", lines: 0 })
    } else {
      const content = data.content ?? ""
      setFile({
        path: next,
        content,
        type: "text",
        lines: content.length === 0 ? 0 : content.split("\n").length,
      })
    }
    setLoading(false)
  }

  function closeFile() {
    generation++
    setFile(undefined)
    setPath(undefined)
    setError(undefined)
    setLoading(false)
    setScrollTop(0)
  }

  return (
    <WorkbenchContext.Provider
      value={{ file, path, loading, error, scrollTop, setScrollTop, openFile, closeFile }}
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
