/**
 * The prompt input chrome: the bordered textarea plus the model line.
 *
 * Handlers stay in `Prompt` (paste needs the keymap, content changes drive the
 * autocomplete and extmark sync) and this block only wires them, so the file
 * holds one visual unit and no business logic.
 */

import type { BoxRenderable, MouseEvent, PasteEvent, TextareaRenderable } from "@opentui/core"
import { EmptyBorder, SplitBorder } from "@tui/component/border"
import { PromptModelMeta } from "./view-model-meta"
import type { PromptUi } from "./ui"

export function PromptInput(ctx: { ui: PromptUi }) {
  const { theme, syntax, leader, placeholderText, bindInput, onContentChange, onCursorChange, onSubmit, handlePaste } =
    ctx.ui
  const props = ctx.ui.props

  return (
    <>
      <box
        border={["left"]}
        borderColor="#ff6800"
        customBorderChars={{
          ...SplitBorder.customBorderChars,
          bottomLeft: "╹",
        }}
        width="100%"
        minWidth={0}
      >
        <box
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          flexShrink={0}
          backgroundColor={theme.backgroundElement}
          flexGrow={1}
          width="100%"
          minWidth={0}
        >
          <textarea
            placeholder={placeholderText()}
            placeholderColor={theme.textMuted}
            textColor={leader() ? theme.textMuted : theme.text}
            focusedTextColor={leader() ? theme.textMuted : theme.text}
            minHeight={2}
            maxHeight={12}
            onContentChange={() => onContentChange(ctx.ui.input()?.plainText ?? "")}
            onCursorChange={() => onCursorChange()}
            onKeyDown={(e: { preventDefault(): void }) => {
              if (props.disabled) {
                e.preventDefault()
                return
              }
            }}
            onSubmit={() => onSubmit()}
            onPaste={(event: PasteEvent) => handlePaste(event)}
            ref={(r: TextareaRenderable) => bindInput(r)}
            onMouseDown={(r: MouseEvent) => r.target?.focus()}
            focusedBackgroundColor={theme.backgroundElement}
            cursorColor={props.disabled ? theme.backgroundElement : theme.text}
            syntaxStyle={syntax()}
          />
          <PromptModelMeta ui={ctx.ui} />
        </box>
      </box>
      <box
        height={1}
        flexShrink={0}
        width="100%"
        minWidth={0}
        border={["left"]}
        borderColor="#ff6800"
        customBorderChars={{
          ...EmptyBorder,
          vertical: theme.backgroundElement.a !== 0 ? "╹" : " ",
        }}
      >
        <box
          height={1}
          border={["bottom"]}
          borderColor={theme.backgroundElement}
          customBorderChars={
            theme.backgroundElement.a !== 0
              ? {
                  ...EmptyBorder,
                  horizontal: "▀",
                }
              : {
                  ...EmptyBorder,
                  horizontal: " ",
                }
          }
        />
      </box>
    </>
  )
}
