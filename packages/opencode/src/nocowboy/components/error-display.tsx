import { Show, type JSX } from "solid-js"
import { isNocowboyError } from "@/nocowboy/errors"
import { t } from "@tui/context/i18n"

interface NoCowboyErrorBlockProps {
  error: unknown
  fallback?: JSX.Element
}

export function ErrorBlock(props: NoCowboyErrorBlockProps) {
  return (
    <Show when={isNocowboyError(props.error)} fallback={props.fallback}>
      <box border title={` ${t("status.errorTitle")}`} paddingX={1} paddingY={1}>
        <text>{t("status.errorMessage")}</text>
      </box>
    </Show>
  )
}
