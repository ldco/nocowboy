/**
 * The text of a user turn, with the references it mentions and the queued
 * indicator.
 */

import { Show } from "solid-js"
import type { AgentPart, FilePart } from "@nocowboy/sdk/v2"
import { useI18n } from "../../context/i18n"
import { TextShimmer } from "../text-shimmer"
import { HighlightedText } from "./highlighted-text"

export function UserMessageBody(props: {
  text: string
  references: FilePart[]
  agents: AgentPart[]
  queued?: boolean
}) {
  const i18n = useI18n()

  return (
    <div data-slot="user-message-body">
      <div data-slot="user-message-text" data-queued={props.queued ? "" : undefined}>
        {/* kilocode_change */}
        <HighlightedText text={props.text} references={props.references} agents={props.agents} />
      </div>
      {/* kilocode_change start */}
      <Show when={props.queued}>
        <div data-slot="user-message-queued-indicator">
          <TextShimmer text={i18n.t("ui.message.queued")} />
        </div>
      </Show>
      {/* kilocode_change end */}
    </div>
  )
}
