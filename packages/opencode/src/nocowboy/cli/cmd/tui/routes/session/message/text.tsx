/**
 * Text part: markdown with normalised tables and clickable links, streamed as
 * the model produces it.
 */

import { Show, createMemo } from "solid-js"
import { useTheme } from "@tui/context/theme"
import { formatMarkdownTables, linkifyMarkdown } from "@tui/util/markdown"
import type { AssistantMessage, TextPart as TextPartInfo } from "@nocowboy/sdk/v2"
import { use } from "../context"

export function TextPart(props: { last: boolean; part: TextPartInfo; message: AssistantMessage }) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const content = createMemo(() => {
    const raw = props.part.text.trim()
    // 1. Normalise table column widths for cleaner alignment
    const withTables = formatMarkdownTables(raw)
    // 2. Add OSC 8 hyperlink sequences so URLs are clickable in supported terminals
    return linkifyMarkdown(withTables)
  })
  return (
    <Show when={props.part.text.trim()}>
      <box id={"text-" + props.part.id} paddingLeft={3} marginTop={1} flexShrink={0}>
        <markdown
          syntaxStyle={syntax()}
          streaming={true}
          internalBlockMode="top-level"
          content={content()}
          tableOptions={{ style: "grid" }}
          conceal={ctx.conceal()}
          fg={theme.markdownText}
          bg={theme.background}
        />
      </box>
    </Show>
  )
}
