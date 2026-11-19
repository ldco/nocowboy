/**
 * `Part` dispatches on the part type through `PART_MAPPING`.
 */

import { Show, createMemo } from "solid-js"
import { Dynamic } from "solid-js/web"
import { PART_MAPPING } from "./registry"
import type { MessagePartProps } from "./types"

export function Part(props: MessagePartProps) {
  const component = createMemo(() => PART_MAPPING[props.part.type])
  return (
    <Show when={component()}>
      <Dynamic
        component={component()}
        part={props.part}
        message={props.message}
        hideDetails={props.hideDetails}
        defaultOpen={props.defaultOpen}
        showAssistantCopyPartID={props.showAssistantCopyPartID}
        turnDurationMs={props.turnDurationMs}
      />
    </Show>
  )
}
