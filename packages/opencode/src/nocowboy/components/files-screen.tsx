/**
 * Files screen — the working tree and the project tree.
 *
 * Clicking (or selecting with the keyboard and pressing Enter) opens the file in
 * the Editor tab. It never touches the Chat tab: the conversation keeps its
 * history and scroll position while the user inspects code.
 */
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useSDK } from "@tui/context/sdk"
import { useProject } from "@tui/context/project"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { SectionHeader } from "@/nocowboy/components/section-header"
import { useScreen } from "@/nocowboy/components/nocowboy-bars"
import { useWorkbench, type FileMode } from "@/nocowboy/components/workbench"
import {
  changedFileMarker,
  toChangedFiles,
  type ChangedFile,
} from "@/nocowboy/cli/cmd/tui/component/changed-files"

type GitFileStatus = {
  file: string
  additions: number
  deletions: number
  status: "added" | "deleted" | "modified"
  code?: string
}

type ProjectNode = {
  name: string
  path: string
  type: "file" | "directory"
  ignored: boolean
}

type Row =
  | { kind: "changed"; file: ChangedFile }
  | { kind: "parent"; path: string }
  | { kind: "directory"; node: ProjectNode }
  | { kind: "file"; node: ProjectNode }

function parentDir(dir: string): string {
  const parts = dir.split("/").filter(Boolean)
  parts.pop()
  return parts.join("/")
}

export function FilesScreen() {
  const sdk = useSDK()
  const project = useProject()
  const { theme } = useTheme()
  const screen = useScreen()
  const workbench = useWorkbench()

  const [tick, setTick] = createSignal(0)
  const [changedOpen, setChangedOpen] = createSignal(true)
  const [projectOpen, setProjectOpen] = createSignal(true)
  const [dir, setDir] = createSignal("")
  const [selected, setSelected] = createSignal(0)

  const [status] = createResource(
    () => ({ tick: tick(), directory: project.instance.directory() }),
    async (input) => {
      const result = await sdk.client.vcs
        .status({ directory: input.directory }, { throwOnError: false })
        .catch(() => undefined)
      return toChangedFiles((result?.data ?? []) as GitFileStatus[])
    },
  )
  const changed = createMemo(() => status.latest ?? status() ?? [])

  const [nodes] = createResource(
    () => ({ dir: dir(), directory: project.instance.directory() }),
    async (input) => {
      const result = await sdk.client.file
        .list({ path: input.dir || ".", directory: input.directory }, { throwOnError: false })
        .catch(() => undefined)
      return ((result?.data ?? []) as ProjectNode[]).filter((node) => node.name !== ".git")
    },
  )
  const entries = createMemo(() => nodes.latest ?? nodes() ?? [])

  createEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 3_000)
    onCleanup(() => clearInterval(timer))
  })

  // A folder change invalidates the flat row indexes, so start from the top.
  createEffect(() => {
    dir()
    setSelected(0)
  })

  const changedRows = createMemo<Row[]>(() =>
    changedOpen() ? changed().map((file) => ({ kind: "changed" as const, file })) : [],
  )
  const projectRows = createMemo<Row[]>(() => {
    if (!projectOpen()) return []
    const rows: Row[] = []
    if (dir()) rows.push({ kind: "parent", path: parentDir(dir()) })
    for (const node of entries()) {
      rows.push(
        node.type === "directory"
          ? { kind: "directory", node }
          : { kind: "file", node },
      )
    }
    return rows
  })
  const rows = createMemo<Row[]>(() => [...changedRows(), ...projectRows()])
  const projectOffset = createMemo(() => changedRows().length)

  async function open(path: string, mode: FileMode) {
    screen.setScreen("edit")
    await workbench.openFile(path, { mode })
  }

  function activate(row: Row) {
    // A changed row is a working-tree change: open its diff. The project tree
    // is just reading, so it opens in view mode.
    if (row.kind === "changed") return void open(row.file.file, "diff")
    if (row.kind === "parent") return setDir(row.path)
    if (row.kind === "directory") return setDir(row.node.path)
    return void open(row.node.path, "view")
  }

  useKeyboard((event) => {
    const list = rows()
    if (list.length === 0) return
    if (event.name === "up") {
      event.preventDefault?.()
      setSelected((index) => (index - 1 + list.length) % list.length)
      return
    }
    if (event.name === "down") {
      event.preventDefault?.()
      setSelected((index) => (index + 1) % list.length)
      return
    }
    if (event.name === "return") {
      event.preventDefault?.()
      const row = list[Math.min(selected(), list.length - 1)]
      if (row) activate(row)
    }
  })

  const rowBackground = (index: number) => (selected() === index ? theme.backgroundElement : undefined)

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" justifyContent="space-between" alignItems="center" flexShrink={0}>
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          {t("screen.files")}
        </text>
        <text fg={theme.textMuted} wrapMode="none">
          {dir() ? `~/${dir()}` : "~"}
        </text>
      </box>

      <scrollbox flexGrow={1} minHeight={0} paddingRight={1}>
        <box flexDirection="column">
          <SectionHeader
            title={t("files.changed")}
            count={changed().length}
            collapsed={!changedOpen()}
            onToggle={() => setChangedOpen((value) => !value)}
            paddingTop={1}
          />
          <Show when={changedOpen()}>
            <Show
              when={changed().length > 0}
              fallback={<text fg={theme.textMuted}>{t("files.empty")}</text>}
            >
              <For each={changedRows()}>
                {(row, index) => {
                  const file = row.kind === "changed" ? row.file : undefined
                  if (!file) return null
                  const marker = changedFileMarker(file)
                  return (
                    <box
                      flexDirection="row"
                      gap={1}
                      justifyContent="space-between"
                      backgroundColor={rowBackground(index())}
                      onMouseOver={() => setSelected(index())}
                      onMouseUp={(event: { button?: number; preventDefault?: () => void }) => {
                        // Open on mouse-up: switching the screen on mouse-down
                        // moves the editor toolbar under the cursor, and the
                        // matching mouse-up would click its first button.
                        if (event?.button !== undefined && event.button !== 0) return
                        event?.preventDefault?.()
                        activate(row)
                      }}
                    >
                      <box flexDirection="row" gap={1} flexShrink={1}>
                        <text
                          flexShrink={0}
                          wrapMode="none"
                          fg={
                            marker === "D"
                              ? theme.diffRemoved
                              : marker === "M"
                                ? theme.textMuted
                                : theme.diffAdded
                          }
                        >
                          {marker}
                        </text>
                        <text fg={theme.text} wrapMode="none">
                          {file.file}
                        </text>
                      </box>
                      <box flexDirection="row" gap={1} flexShrink={0}>
                        <Show when={file.additions > 0}>
                          <text fg={theme.diffAdded}>+{file.additions}</text>
                        </Show>
                        <Show when={file.deletions > 0}>
                          <text fg={theme.diffRemoved}>-{file.deletions}</text>
                        </Show>
                      </box>
                    </box>
                  )
                }}
              </For>
            </Show>
          </Show>

          <SectionHeader
            title={t("files.project")}
            count={entries().length}
            collapsed={!projectOpen()}
            onToggle={() => setProjectOpen((value) => !value)}
            paddingTop={1}
          />
          <Show when={projectOpen()}>
            <For each={projectRows()}>
              {(row, index) => {
                const position = () => projectOffset() + index()
                if (row.kind === "parent") {
                  return (
                    <box
                      flexDirection="row"
                      backgroundColor={rowBackground(position())}
                      onMouseOver={() => setSelected(position())}
                      onMouseUp={(event: { button?: number; preventDefault?: () => void }) => {
                        // Open on mouse-up: switching the screen on mouse-down
                        // moves the editor toolbar under the cursor, and the
                        // matching mouse-up would click its first button.
                        if (event?.button !== undefined && event.button !== 0) return
                        event?.preventDefault?.()
                        activate(row)
                      }}
                    >
                      <text fg={theme.textMuted} wrapMode="none">
                        {icons.arrowLeft} {t("files.parent")}
                      </text>
                    </box>
                  )
                }
                if (row.kind === "directory") {
                  return (
                    <box
                      flexDirection="row"
                      backgroundColor={rowBackground(position())}
                      onMouseOver={() => setSelected(position())}
                      onMouseUp={(event: { button?: number; preventDefault?: () => void }) => {
                        // Open on mouse-up: switching the screen on mouse-down
                        // moves the editor toolbar under the cursor, and the
                        // matching mouse-up would click its first button.
                        if (event?.button !== undefined && event.button !== 0) return
                        event?.preventDefault?.()
                        activate(row)
                      }}
                    >
                      <text
                        fg={row.node.ignored ? theme.textMuted : theme.info}
                        wrapMode="none"
                      >
                        {row.node.name}/
                      </text>
                    </box>
                  )
                }
                if (row.kind === "file") {
                  return (
                    <box
                      flexDirection="row"
                      backgroundColor={rowBackground(position())}
                      onMouseOver={() => setSelected(position())}
                      onMouseUp={(event: { button?: number; preventDefault?: () => void }) => {
                        // Open on mouse-up: switching the screen on mouse-down
                        // moves the editor toolbar under the cursor, and the
                        // matching mouse-up would click its first button.
                        if (event?.button !== undefined && event.button !== 0) return
                        event?.preventDefault?.()
                        activate(row)
                      }}
                    >
                      <text
                        fg={row.node.ignored ? theme.textMuted : theme.text}
                        wrapMode="none"
                      >
                        {row.node.name}
                      </text>
                    </box>
                  )
                }
                return null
              }}
            </For>
          </Show>
        </box>
      </scrollbox>
    </box>
  )
}
