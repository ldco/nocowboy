/**
 * User turn: attachments, highlighted text, the copy and revert actions.
 */

import { Show } from "solid-js"
import type { Part as PartType, UserMessage } from "@nocowboy/sdk/v2"
import { useDialog } from "../../context/dialog"
import { ImagePreview } from "../image-preview"
import { UserAttachments } from "./user-attachments"
import { UserMessageActions } from "./user-actions"
import { UserMessageBody } from "./user-body"
import { createUserMessageContent } from "./user-content"
import { createUserMessageState } from "./user-state"
import type { UserActions } from "./types"

export function UserMessageDisplay(props: {
  message: UserMessage
  parts: PartType[]
  actions?: UserActions
  queued?: boolean // kilocode_change
}) {
  const dialog = useDialog()
  const content = createUserMessageContent(props)
  const state = createUserMessageState({ message: props.message, text: content.text, actions: props.actions })

  const openImagePreview = (url: string, alt?: string) => {
    dialog.show(() => <ImagePreview src={url} alt={alt} />)
  }

  return (
    <div data-component="user-message">
      <UserAttachments files={content.attachments()} queued={props.queued} onOpen={openImagePreview} />
      <Show when={content.text()}>
        <>
          <UserMessageBody
            text={content.text()}
            references={content.inlineFiles()}
            agents={content.agents()}
            queued={props.queued}
          />
          <UserMessageActions
            metaHead={content.metaHead()}
            metaTail={content.metaTail()}
            copied={state.copied()}
            busy={state.busy()}
            canRevert={!!props.actions?.revert}
            onCopy={state.handleCopy}
            onRevert={state.revert}
          />
        </>
      </Show>
    </div>
  )
}
