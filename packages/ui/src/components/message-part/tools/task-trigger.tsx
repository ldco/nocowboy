/**
 * The task tool trigger card: spinner, agent name, description and the "open
 * the child session" affordance.
 */

import { Show } from "solid-js"
import { Icon } from "../../icon"
import { Spinner } from "../../spinner"

export function TaskTrigger(props: {
  running: boolean
  title: string
  subtitle: string | undefined
  tone: string | undefined
  clickable: boolean
}) {
  return (
    <div data-component="task-tool-card">
      <div data-slot="basic-tool-tool-info-structured">
        <div data-slot="basic-tool-tool-info-main">
          <Show when={props.running}>
            <span data-component="task-tool-spinner" style={{ color: props.tone ?? "var(--icon-interactive-base)" }}>
              <Spinner />
            </span>
          </Show>
          <span data-component="task-tool-title" style={{ color: props.tone ?? "var(--text-strong)" }}>
            {props.title}
          </span>
          <Show when={props.subtitle}>
            <span data-slot="basic-tool-tool-subtitle">{props.subtitle}</span>
          </Show>
        </div>
      </div>
      <Show when={props.clickable}>
        <div data-component="task-tool-action">
          <Icon name="square-arrow-top-right" size="small" />
        </div>
      </Show>
    </div>
  )
}
