/**
 * Changed-files sidebar pieces.
 *
 * The working tree now lives in two screens: the Files screen lists every
 * changed file and opens its diff, while the Info tab keeps one compact summary
 * line (`ChangedFilesSummary`). The summary is presentational: data comes from
 * the caller, which keeps it renderable by `testRender` without the full TUI
 * provider tree.
 */
import type { ColorInput } from "@opentui/core"
import { Show, type JSX } from "solid-js"
import { t } from "@tui/context/i18n"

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
