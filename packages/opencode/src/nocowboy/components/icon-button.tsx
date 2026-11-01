import { createSignal, Show } from "solid-js"
import type { ColorInput } from "@opentui/core"
import { useTheme } from "@tui/context/theme"

/** The slice of the theme an icon button needs; lets the view render in tests. */
export type IconButtonTheme = {
  text: ColorInput
  textMuted: ColorInput
  backgroundPanel: ColorInput
  border: ColorInput
}

/**
 * Icon-only toolbar button that names itself on hover.
 *
 * The prompt toolbar is a row of glyphs (YOLO, backlog import, finish roadmap,
 * autopilot) with one cell of room each, so the label cannot be permanent. The
 * hint is drawn as an absolutely positioned box one row below the icon: the
 * mouse never has to move, the toolbar layout never shifts while the pointer
 * travels between neighbours, and mouse-out clears it. `right={0}` anchors the
 * hint to the icon's right edge so it grows leftwards into the screen instead of
 * off the right edge (the toolbar sits at the end of the prompt bar).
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

  return (
    <box
      position="relative"
      flexShrink={0}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseUp={() => {
        setHover(false)
        if (props.disabled) return
        props.onPress()
      }}
    >
      <text fg={props.disabled ? props.theme.textMuted : (props.fg ?? props.theme.textMuted)} paddingLeft={1} paddingRight={1}>
        {props.icon}
      </text>
      <Show when={hover()}>
        <box
          position="absolute"
          top={1}
          right={0}
          zIndex={400}
          flexShrink={0}
          backgroundColor={props.theme.backgroundPanel}
          border={["left", "right"]}
          borderColor={props.theme.border}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={props.theme.text} wrapMode="none">
            {props.disabled ? (props.disabledHint ?? props.hint) : props.hint}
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
