import { createMemo, createSignal, Show, type JSX } from "solid-js"
import type { BoxRenderable, ColorInput } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { formatShortcut } from "@/nocowboy/util/shortcut-format"

/**
 * One hover tooltip for every prompt button.
 *
 * A TUI has no permanent room for a button's label: the prompt toolbar is a row
 * of single-cell glyphs, and wrapping each one in a caption would cost a row per
 * button. The tooltip is therefore drawn as an absolutely positioned box one row
 * ABOVE the button while the pointer is inside it, and disappears on mouse-out.
 * `bottom={1}` is deliberate: the toolbar sits on the last row of the prompt bar,
 * so a box below it would be painted over by the prompt's bottom border.
 *
 * The width is explicit. An auto-width absolute box is measured against its
 * PARENT, which is the one-cell button, so the text would collapse to a single
 * character. Sizing the box from `Bun.stringWidth` keeps the whole label visible
 * regardless of the button width; on a narrow terminal the box is clamped to the
 * space between the button and the left screen edge and the text truncates with
 * an ellipsis instead of vanishing off-screen.
 *
 * Every prompt action renders through this component, so a new button cannot
 * silently ship without the same hover behaviour as its neighbours.
 */

/** The slice of the theme a tooltip needs; lets the view render in tests. */
export type HoverTipTheme = {
  text: ColorInput
  textMuted: ColorInput
  backgroundPanel: ColorInput
  border: ColorInput
}

/** Narrowest a tooltip may become before it is clipped by the screen edge. */
const MIN_TIP_WIDTH = 8

export function HoverTipView(props: {
  hint: string
  theme: HoverTipTheme
  /** Optional keyboard shortcut, appended to the hint in parentheses. */
  shortcut?: string
  disabled?: boolean
  onPress?: () => void
  children: JSX.Element
}) {
  const [hover, setHover] = createSignal(false)
  // Press ownership: the action belongs to a down+up pair on THIS element.
  let pressed = false
  let host: BoxRenderable | undefined
  // Right edge of the button in screen columns: the tooltip may only grow
  // leftwards up to that point, so its width cannot exceed the distance to the
  // left edge.
  const [anchor, setAnchor] = createSignal(0)

  // `shortcut` is declared as a string, but call sites read live keymap data:
  // an unbound command or a plugin can still deliver `undefined` or an object
  // at runtime. Only a string may reach the template; anything else renders the
  // hint without parentheses instead of `[object Object]`.
  const shortcut = createMemo(() => {
    if (typeof props.shortcut !== "string") return ""
    return formatShortcut(props.shortcut)
  })
  const label = createMemo(() => {
    if (!props.hint) return ""
    const value = shortcut()
    return value ? `${props.hint} (${value})` : props.hint
  })
  // borders (2) + padding (2)
  const contentWidth = createMemo(() => Bun.stringWidth(label()) + 4)
  const tipWidth = createMemo(() => {
    const limit = anchor()
    if (limit <= 0) return contentWidth()
    return Math.min(contentWidth(), Math.max(MIN_TIP_WIDTH, limit))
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
        setHover(true)
      }}
      // A resize re-lays out the toolbar under a still-hovered pointer. Re-read
      // the anchor so the tooltip width is clamped against the new position.
      onSizeChange={() => {
        if (hover() && host) setAnchor(host.screenX + host.width)
      }}
      onMouseDown={() => {
        pressed = true
      }}
      onMouseOut={() => {
        setHover(false)
        pressed = false
      }}
      onMouseUp={() => {
        setHover(false)
        const owned = pressed
        pressed = false
        if (!owned || props.disabled) return
        props.onPress?.()
      }}
    >
      {props.children}
      <Show when={hover() && label()}>
        <box
          position="absolute"
          bottom={1}
          right={0}
          width={tipWidth()}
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

/** `HoverTipView` bound to the active theme. */
export function HoverTip(props: {
  hint: string
  shortcut?: string
  disabled?: boolean
  onPress?: () => void
  children: JSX.Element
}) {
  const { theme } = useTheme()
  return <HoverTipView {...props} theme={theme} />
}
