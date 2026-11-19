/**
 * The edit tool trigger: title, filename, directory and the change badge.
 */

import { Show } from "solid-js"
import { useI18n } from "../../../context/i18n"
import { DiffChanges } from "../../diff-changes"
import { TextShimmer } from "../../text-shimmer"
import { getDirectory } from "../util"

export function EditTrigger(props: {
  filename: string
  filePath: string | undefined
  pending: boolean
  filediff: { additions: number; deletions: number } | undefined
}) {
  const i18n = useI18n()

  return (
    <div data-component="edit-trigger">
      <div data-slot="message-part-title-area">
        <div data-slot="message-part-title">
          <span data-slot="message-part-title-text">
            <TextShimmer text={i18n.t("ui.messagePart.title.edit")} active={props.pending} />
          </span>
          <Show when={!props.pending}>
            <span data-slot="message-part-title-filename">{props.filename}</span>
          </Show>
        </div>
        <Show when={!props.pending && props.filePath?.includes("/")}>
          <div data-slot="message-part-path">
            <span data-slot="message-part-directory">{getDirectory(props.filePath!)}</span>
          </div>
        </Show>
      </div>
      <div data-slot="message-part-actions">
        <Show when={!props.pending && props.filediff}>
          <DiffChanges changes={props.filediff!} />
        </Show>
      </div>
    </div>
  )
}
