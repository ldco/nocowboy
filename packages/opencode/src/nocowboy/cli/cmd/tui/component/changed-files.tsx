/**
 * Changed-files sidebar pieces.
 *
 * The working tree is shown in two places:
 * - Info keeps a one-line summary (`ChangedFilesSummary`) of the session's diff;
 * - the `changed` tab renders the full, scrollable list (`ChangedFilesTab`) from
 *   `git status` and opens the existing diff dialog on click.
 *
 * Both views are presentational: data and the open action come from the caller,
 * which keeps them renderable by `testRender` without the full TUI provider tree.
 */
import type { ColorInput } from "@opentui/core"
import { For, Show, type JSX } from "solid-js"
import { t } from "@tui/context/i18n"
import { SectionHeader } from "@/nocowboy/components/section-header"

/** A diff entry that is guaranteed to have a file path. */
export type ChangedFile = {
  file: string
  additions: number
  deletions: number
  status?: "added" | "deleted" | "modified"
  /** Raw `git status --porcelain` code, e.g. `??` for untracked. */
  code?: string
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
  code?: string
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

/**
 * One ASCII letter per git state. Letters (not symbols) are the only indicator
 * that renders identically in every terminal and every icon tier — the Files
 * tab must never show a tofu box where a status belongs.
 */
export function changedFileMarker(file: Pick<ChangedFile, "code" | "status">): "U" | "A" | "D" | "M" {
  if (file.code === "??") return "U"
  if (file.status === "added") return "A"
  if (file.status === "deleted") return "D"
  return "M"
}

function markerFg(marker: ReturnType<typeof changedFileMarker>, theme: ChangedFilesTheme): ColorInput {
  if (marker === "D") return theme.diffRemoved
  if (marker === "M") return theme.textMuted
  return theme.diffAdded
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
  /** True before the first git-status response arrives. */
  loading?: boolean
}): JSX.Element {
  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <SectionHeader title={t("files.changed")} count={props.files.length} theme={props.theme} />
      <Show
        when={props.files.length > 0}
        fallback={
          <text fg={props.theme.textMuted}>
            {props.loading ? t("sidebar.loading") : t("sidebar.noChangedFiles")}
          </text>
        }
      >
        <scrollbox flexGrow={1} paddingRight={1}>
          <For each={props.files}>
          {(file) => {
            const marker = changedFileMarker(file)
            return (
              <box
                flexDirection="row"
                gap={1}
                justifyContent="space-between"
                onMouseDown={() => props.onOpen(file)}
              >
                <box flexDirection="row" gap={1} flexShrink={1}>
                  <text flexShrink={0} fg={markerFg(marker, props.theme)} wrapMode="none">
                    {marker}
                  </text>
                  <text fg={props.theme.text} wrapMode="none">
                    {file.file}
                  </text>
                </box>
                <box flexDirection="row" gap={1} flexShrink={0}>
                  <Show when={file.additions > 0}>
                    <text fg={props.theme.diffAdded}>+{file.additions}</text>
                  </Show>
                  <Show when={file.deletions > 0}>
                    <text fg={props.theme.diffRemoved}>-{file.deletions}</text>
                  </Show>
                </box>
              </box>
            )
          }}
        </For>
      </scrollbox>
    </Show>
    </box>
  )
}
