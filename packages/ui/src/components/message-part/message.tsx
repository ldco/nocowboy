/**
 * `Message` dispatches on the role to the user or assistant display.
 */

import { Switch, Match } from "solid-js"
import type { AssistantMessage, UserMessage } from "@nocowboy/sdk/v2"
import { AssistantMessageDisplay } from "./assistant"
import { UserMessageDisplay } from "./user"
import type { MessageProps } from "./types"

export function Message(props: MessageProps) {
  return (
    <Switch>
      <Match when={props.message.role === "user" && props.message}>
        {(userMessage) => (
          <UserMessageDisplay
            message={userMessage() as UserMessage}
            parts={props.parts}
            actions={props.actions}
            queued={props.queued} // kilocode_change
          />
        )}
      </Match>
      <Match when={props.message.role === "assistant" && props.message}>
        {(assistantMessage) => (
          <AssistantMessageDisplay
            message={assistantMessage() as AssistantMessage}
            parts={props.parts}
            showAssistantCopyPartID={props.showAssistantCopyPartID}
            showReasoningSummaries={props.showReasoningSummaries}
          />
        )}
      </Match>
    </Switch>
  )
}
