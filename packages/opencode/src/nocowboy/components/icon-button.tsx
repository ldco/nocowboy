import { createMemo, createSignal, Show } from "solid-js"
import type { BoxRenderable, ColorInput } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { useActionItem } from "./action-hint"

/** The slice of the theme an icon button needs; lets the view render in tests. */
export type IconButtonTheme = {
  text: ColorInput
  textMuted: ColorInput
  backgroundPanel: ColorInput
  border: ColorInput
}

/** Narrowest a hint may become before it is clipped by the screen edge. */
const MIN_HINT_WIDTH = 8

/**
 * Icon-only toolbar button that names itself on hover.
 *
 * The prompt toolbar is a row of glyphs (commit, backlog import, roadmap,
 * autopilot) with one cell of room each, so the label cannot be permanent. The
 * hint is drawn as an absolutely positioned box one row ABOVE the icon: the
 * toolbar sits on the last row of the prompt bar, so a box below it is painted
 * over by the prompt's bottom border. `right={0}` anchors the hint to the icon's
 * right edge so it grows leftwards into the screen instead of off the right
 * edge.
 *
 * The width is explicit on purpose. An auto-width absolute box is measured
 * against its PARENT, which is the three-column icon cell, so the text child
 * would be measured with an available width of one cell and collapse to a
 * single character. Sizing the box from `Bun.stringWidth` makes the hint render
 * with its full text regardless of the icon width; on a narrow terminal the box
 * is clamped to the space between the icon and the left screen edge and the
 * text truncates with an ellipsis instead of vanishing off-screen.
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
  const [hover, setHover] = createSignal(false)
  let host: BoxRenderable | undefined
  // Right edge of the icon in screen columns: the hint may only grow leftwards
  // up to that point, so its width cannot exceed the distance to the left edge.
  const [anchor, setAnchor] = createSignal(0)

  const label = createMemo(() => (props.disabled ? (props.disabledHint ?? props.hint) : props.hint))
  const action = useActionItem(() => ({
    hint: label(),
    icon: props.icon,
    enabled: !props.disabled,
    run: () => {
      if (!props.disabled) props.onPress()
    },
  }))
  // borders (2) + padding (2)
  const contentWidth = createMemo(() => Bun.stringWidth(label()) + 4)
  const hintWidth = createMemo(() => {
    const limit = anchor()
    if (limit <= 0) return contentWidth()
    return Math.min(contentWidth(), Math.max(MIN_HINT_WIDTH, limit))
  })

  return (
    <box
      position="relative"
      flexShrink={0}
      // `screenX` needs the layout pass; reading it on hover is enough and
      // survives the toolbar being re-laid out between hovers.
      ref={(r: BoxRenderable) => (host = r)}
      onMouseOver={() => {
        if (host) setAnchor(host.screenX + host.width)
        action.hover()
        setHover(true)
      }}
      onMouseOut={() => setHover(false)}
      onMouseUp={() => {
        setHover(false)
        if (props.disabled) return
        props.onPress()
      }}
    >
      <text fg={props.disabled ? props.theme.textMuted : (action.focused() ? props.theme.text : (props.fg ?? props.theme.textMuted))} paddingLeft={1} paddingRight={1}>
        {props.icon}
      </text>
      <Show when={hover() && label()}>
        <box
          position="absolute"
          bottom={1}
          right={0}
          width={hintWidth()}
          flexShrink={0}
          backgroundColor={props.theme.backgroundPanel}
          border={["left", "right"]}
          borderColor={props.theme.border}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={props.theme.text} wrapMode="none" truncate>
            {label()}
          </text>
        </box>
      </Show>
    </box>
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
