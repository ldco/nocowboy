/**
 * SectionHeader — the one section header for the whole TUI.
 *
 * Every counted list section (Roadmap states, Changed files, Agents, MCP, Token
 * usage) renders through this component. The point is uniformity: the fold
 * marker, title, separator and count cannot drift apart between two lists that
 * were written at different times.
 *
 * Visual hierarchy (see `docs/features/ui-design-system.md`):
 * - primary headers (tab names, screen titles) are `theme.text` + bold and are
 *   rendered by the screen itself, not by this component;
 * - secondary headers (list sections) are `theme.textMuted` + bold;
 * - the count follows the title after a `·` separator in the same muted tone.
 */
import type { ColorInput } from "@opentui/core"
import { TextAttributes } from "@opentui/core"
import { Show, type JSX } from "solid-js"
import { useTheme } from "@tui/context/theme"
import { icons } from "@/nocowboy/icons"

/** The slice of the theme a section header needs. */
export type SectionHeaderTheme = {
  textMuted: ColorInput
}

export function SectionHeader(props: {
  title: string
  /** Omitted for headers that are not a counted section. */
  count?: number
  /**
   * Extra label rendered after the count (` · <note>`). A counted section that
   * spans several releases says which ones; a count without its release is
   * indistinguishable from leftover work of a closed release.
   */
  note?: string
  /** Fold state; only meaningful together with `onToggle`. */
  collapsed?: boolean
  /** Makes the header collapsible. Omit for a static header. */
  onToggle?: () => void
  /** Optional right-aligned control (e.g. the audit action). */
  action?: JSX.Element
  /** Explicit theme for plugin views that render outside the window context. */
  theme?: SectionHeaderTheme
  /** Gap above the header; sections use 1. */
  paddingTop?: number
}) {
  // Resolve the context at component init (Solid requires that), but allow a
  // plugin to inject the theme it already has from the plugin API.
  const context = props.theme ? undefined : useTheme()
  const fg = () => props.theme?.textMuted ?? context!.theme.textMuted

  const label = () => {
    const marker = props.onToggle ? `${props.collapsed ? icons.foldClosed : icons.foldOpen} ` : ""
    const count = props.count === undefined ? "" : ` · ${props.count}`
    const note = props.note === undefined || props.note.length === 0 ? "" : ` · ${props.note}`
    return `${marker}${props.title}${count}${note}`
  }

  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      gap={1}
      flexShrink={0}
      paddingTop={props.paddingTop}
    >
      <text
        fg={fg()}
        attributes={TextAttributes.BOLD}
        wrapMode="none"
        flexShrink={1}
        onMouseDown={
          props.onToggle
            ? (event: { preventDefault?: () => void }) => {
                event?.preventDefault?.()
                props.onToggle?.()
              }
            : undefined
        }
      >
        {label()}
      </text>
      <Show when={props.action}>{props.action}</Show>
    </box>
  )
}
