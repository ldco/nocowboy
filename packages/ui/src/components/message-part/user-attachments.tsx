/**
 * The attachment strip of a user message: images open a preview, files show an
 * icon and their name.
 */

import { For, Show } from "solid-js"
import type { FilePart } from "@nocowboy/sdk/v2"
import { useI18n } from "../../context/i18n"
import { FileIcon } from "../file-icon"
import { kind } from "../message-file"

export function UserAttachments(props: {
  files: FilePart[]
  queued?: boolean
  onOpen: (url: string, alt?: string) => void
}) {
  const i18n = useI18n()

  return (
    <Show when={props.files.length > 0}>
      <div data-slot="user-message-attachments">
        <For each={props.files}>
          {(file) => {
            const type = kind(file)
            const name = file.filename ?? i18n.t("ui.message.attachment.alt")

            return (
              <div
                data-slot="user-message-attachment"
                data-type={type}
                data-clickable={type === "image" ? "true" : undefined}
                data-queued={props.queued ? "" : undefined} // kilocode_change
                title={type === "file" ? name : undefined}
                onClick={() => {
                  if (type === "image") props.onOpen(file.url, name)
                }}
              >
                <Show
                  when={type === "image"}
                  fallback={
                    <div data-slot="user-message-attachment-file">
                      <FileIcon node={{ path: name, type: "file" }} />
                      <span data-slot="user-message-attachment-name">{name}</span>
                    </div>
                  }
                >
                  <img data-slot="user-message-attachment-image" src={file.url} alt={name} />
                </Show>
              </div>
            )
          }}
        </For>
      </div>
    </Show>
  )
}
