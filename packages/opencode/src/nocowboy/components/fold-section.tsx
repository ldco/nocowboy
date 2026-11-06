/**
 * FoldSection — one foldable counted section for the whole TUI.
 *
 * SectionHeader owns the fold marker; this owns the fold state, so a list
 * section cannot drift into its own `createSignal` + `length > 2` rule. Every
 * section is foldable from the first item, exactly like the roadmap states.
 */
import { createSignal, Show, type JSX } from "solid-js"
import { SectionHeader, type SectionHeaderTheme } from "./section-header"

export function FoldSection(props: {
  title: string
  /** Omitted for a header that is not a counted section. */
  count?: number
  /** Defaults to open. */
  initialOpen?: boolean
  /** Optional right-aligned control (e.g. an audit action). */
  action?: JSX.Element
  /** Explicit theme for plugin views that render outside the window context. */
  theme?: SectionHeaderTheme
  paddingTop?: number
  children: JSX.Element
}) {
  const [open, setOpen] = createSignal(props.initialOpen ?? true)
  return (
    <box>
      <SectionHeader
        title={props.title}
        count={props.count}
        collapsed={!open()}
        onToggle={() => setOpen((value) => !value)}
        action={props.action}
        theme={props.theme}
        paddingTop={props.paddingTop}
      />
      <Show when={open()}>{props.children}</Show>
    </box>
  )
}
