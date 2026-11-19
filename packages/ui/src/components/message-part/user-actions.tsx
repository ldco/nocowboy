/**
 * The meta line and the copy / revert buttons under a user message.
 */

import { Show } from "solid-js"
import { useI18n } from "../../context/i18n"
import { Tooltip } from "../tooltip"
import { IconButton } from "../icon-button"

export function UserMessageActions(props: {
  metaHead: string
  metaTail: string
  copied: boolean
  busy: boolean
  canRevert: boolean
  onCopy: () => Promise<void> | void
  onRevert: () => void
}) {
  const i18n = useI18n()

  return (
    <div data-slot="user-message-copy-wrapper">
      <Show when={props.metaHead || props.metaTail}>
        <span data-slot="user-message-meta-wrap">
          <Show when={props.metaHead}>
            <span data-slot="user-message-meta" class="text-12-regular text-text-weak cursor-default">
              {props.metaHead}
            </span>
          </Show>
          <Show when={props.metaHead && props.metaTail}>
            <span data-slot="user-message-meta-sep" class="text-12-regular text-text-weak cursor-default">
              {"\u00A0\u00B7\u00A0"}
            </span>
          </Show>
          <Show when={props.metaTail}>
            <span data-slot="user-message-meta-tail" class="text-12-regular text-text-weak cursor-default">
              {props.metaTail}
            </span>
          </Show>
        </span>
      </Show>
      <Show when={props.canRevert}>
        <Tooltip value={i18n.t("ui.message.revertMessage")} placement="top" gutter={4}>
          <IconButton
            icon="reset"
            size="normal"
            variant="ghost"
            disabled={props.busy}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              props.onRevert()
            }}
            aria-label={i18n.t("ui.message.revertMessage")}
          />
        </Tooltip>
      </Show>
      <Tooltip
        value={props.copied ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
        placement="top"
        gutter={4}
      >
        <IconButton
          icon={props.copied ? "check" : "copy"}
          size="normal"
          variant="ghost"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(event) => {
            event.stopPropagation()
            void props.onCopy()
          }}
          aria-label={props.copied ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
        />
      </Tooltip>
    </div>
  )
}
