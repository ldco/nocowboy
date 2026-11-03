import type { ColorInput } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { HoverTipView, type HoverTipTheme } from "./hover-tip"

/** The slice of the theme an icon button needs; lets the view render in tests. */
export type IconButtonTheme = HoverTipTheme

/**
 * Icon-only toolbar button that names itself on hover.
 *
 * The prompt toolbar is a row of glyphs (commit, backlog import, roadmap,
 * autopilot) with one cell of room each, so the label cannot be permanent. The
 * tooltip behaviour lives in `HoverTipView` and is shared with every other
 * prompt action, so the row cannot drift into two different hover models.
 */
export function IconButtonView(props: {
  icon: string
  hint: string
  theme: IconButtonTheme
  /** Icon colour; defaults to the muted toolbar colour. */
  fg?: ColorInput
  disabled?: boolean
  /** Shown instead of `hint` while disabled: why the action is unavailable. */
  disabledHint?: string
  onPress: () => void
}) {
  return (
    <HoverTipView
      hint={props.disabled ? (props.disabledHint ?? props.hint) : props.hint}
      theme={props.theme}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <text
        fg={props.disabled ? props.theme.textMuted : (props.fg ?? props.theme.textMuted)}
        paddingLeft={1}
        paddingRight={1}
      >
        {props.icon}
      </text>
    </HoverTipView>
  )
}

export function IconButton(props: {
  icon: string
  hint: string
  fg?: ColorInput
  disabled?: boolean
  disabledHint?: string
  onPress: () => void
}) {
  const { theme } = useTheme()
  return <IconButtonView {...props} theme={theme} />
}
