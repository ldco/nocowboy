/**
 * Changed-files sidebar pieces.
 *
 * The session's working-tree diff is shown in two places:
 * - Info keeps a one-line summary (`ChangedFilesSummary`), so the tab stays
 *   focused on the session and its environment;
 * - the `changed` tab renders the full, scrollable list (`ChangedFilesTab`) and
 *   opens the existing diff dialog on click.
 *
 * Both views are presentational: data and the open action come from the caller,
 * which keeps them renderable by `testRender` without the full TUI provider tree.
 */
import type { ColorInput } from "@opentui/core"
import { For, Show, type JSX } from "solid-js"
import { t } from "@tui/context/i18n"

/** A diff entry that is guaranteed to have a file path. */
export type ChangedFile = {
  file: string
  additions: number
  deletions: number
  status?: "added" | "deleted" | "modified"
  patch?: string
}

/** The slice of the theme the changed-files views need. */
export type ChangedFilesTheme = {
  text: ColorInput
  textMuted: ColorInput
  diffAdded: ColorInput
  diffRemoved: ColorInput
}

type DiffLike = {
  file?: string
  additions: number
  deletions: number
  status?: "added" | "deleted" | "modified"
  patch?: string
}

/** Drop legacy diff entries without a file path; they cannot be listed or opened. */
export function toChangedFiles(diffs: readonly DiffLike[]): ChangedFile[] {
  return diffs.flatMap((diff) => (diff.file === undefined ? [] : [{ ...diff, file: diff.file }]))
}

export function changedFilesTotals(files: readonly ChangedFile[]) {
  return {
    count: files.length,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  }
}

/** One-line Info summary: "3 files (+18/-5)". */
export function changedFilesSummary(files: readonly ChangedFile[]): string {
  const { count, additions, deletions } = changedFilesTotals(files)
  return t("sidebar.changedFilesSummary", {
    count,
    added: additions,
    removed: deletions,
  })
}

/** Compact Info section: a single line, no expandable long list. */
export function ChangedFilesSummary(props: {
  files: readonly ChangedFile[]
  theme: ChangedFilesTheme
}): JSX.Element {
  return (
    <Show when={props.files.length > 0}>
      <text fg={props.theme.textMuted} wrapMode="none">
        {changedFilesSummary(props.files)}
      </text>
    </Show>
  )
}

/** Full changed-file list for the `changed` sidebar tab. */
export function ChangedFilesTab(props: {
  files: readonly ChangedFile[]
  theme: ChangedFilesTheme
  onOpen: (file: ChangedFile) => void
}): JSX.Element {
  return (
    <Show
      when={props.files.length > 0}
      fallback={<text fg={props.theme.textMuted}>{t("sidebar.noChangedFiles")}</text>}
    >
      <scrollbox flexGrow={1} paddingRight={1}>
        <For each={props.files}>
          {(file) => (
            <box
              flexDirection="row"
              gap={1}
              justifyContent="space-between"
              onMouseDown={() => props.onOpen(file)}
            >
              <text fg={props.theme.text} wrapMode="none">
                {file.file}
              </text>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <Show when={file.additions > 0}>
                  <text fg={props.theme.diffAdded}>+{file.additions}</text>
                </Show>
                <Show when={file.deletions > 0}>
                  <text fg={props.theme.diffRemoved}>-{file.deletions}</text>
                </Show>
              </box>
            </box>
          )}
        </For>
      </scrollbox>
    </Show>
  )
}
