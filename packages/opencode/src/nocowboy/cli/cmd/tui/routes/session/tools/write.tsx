/**
 * Write tools: the write panel shows the content going to disk, the edit panel
 * shows the resulting diff.
 */

import { For, Match, Show, Switch, createMemo } from "solid-js"
import { useTheme } from "@tui/context/theme"
import { usePathFormatter } from "@tui/context/path-format"
import { Filesystem } from "@/util/filesystem"
import { icons } from "@/nocowboy/icons"
import { splitDiffHunks } from "@/nocowboy/tui/diff"
import { LANGUAGE_EXTENSIONS } from "@/lsp/language"
import type { WriteTool } from "@/tool/write"
import type { ReadTool } from "@/tool/read"
import type { GlobTool } from "@/tool/glob"
import type { GrepTool } from "@/tool/grep"
import type { EditTool } from "@/tool/edit"
import type { ApplyPatchTool } from "@/tool/apply_patch"
import { use } from "../context"
import { BlockTool, InlineTool } from "./layout"
import { Diagnostics } from "./patch"
import { filetype, input, type ToolProps } from "./props"

export function Write(props: ToolProps<typeof WriteTool>) {
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()
  const code = createMemo(() => {
    if (!props.input.content) return ""
    return props.input.content
  })

  return (
    <Switch>
      <Match when={props.metadata.diagnostics !== undefined}>
        <BlockTool title={"# Wrote " + pathFormatter.format(props.input.filePath)} part={props.part}>
          <line_number fg={theme.textMuted} minWidth={3} paddingRight={1}>
            <code
              conceal={false}
              fg={theme.text}
              filetype={filetype(props.input.filePath!)}
              syntaxStyle={syntax()}
              content={code()}
            />
          </line_number>
          <Diagnostics diagnostics={props.metadata.diagnostics} filePath={props.input.filePath ?? ""} />
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool
          icon={icons.arrowLeft}
          pending="Preparing write..."
          complete={props.input.filePath}
          part={props.part}
        >
          Write {pathFormatter.format(props.input.filePath)}
        </InlineTool>
      </Match>
    </Switch>
  )
}

export function Edit(props: ToolProps<typeof EditTool>) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()

  const view = createMemo(() => {
    const diffStyle = ctx.tui.diff_style
    if (diffStyle === "stacked") return "unified"
    // Default to "auto" behavior
    return ctx.width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => filetype(props.input.filePath))

  const diffContent = createMemo(() => props.metadata.diff)
  const hunks = createMemo(() => splitDiffHunks(diffContent() ?? ""))

  return (
    <Switch>
      <Match when={props.metadata.diff !== undefined}>
        <BlockTool title={"← Edit " + pathFormatter.format(props.input.filePath)} part={props.part}>
          <box paddingLeft={1} flexDirection="column">
            <For each={hunks()}>
              {(hunk, i) => (
                <>
                  <Show when={i() > 0}>
                    <text fg={theme.textMuted} alignSelf="center" height={2}>
                      ...
                    </text>
                  </Show>
                  <diff
                    diff={hunk}
                    view={view()}
                    filetype={ft()}
                    syntaxStyle={syntax()}
                    showLineNumbers={true}
                    width="100%"
                    wrapMode={ctx.diffWrapMode()}
                    fg={theme.text}
                    addedBg={theme.diffAddedBg}
                    removedBg={theme.diffRemovedBg}
                    contextBg={theme.diffContextBg}
                    addedSignColor={theme.diffHighlightAdded}
                    removedSignColor={theme.diffHighlightRemoved}
                    lineNumberFg={theme.diffLineNumber}
                    lineNumberBg={theme.diffContextBg}
                    addedLineNumberBg={theme.diffAddedLineNumberBg}
                    removedLineNumberBg={theme.diffRemovedLineNumberBg}
                  />
                </>
              )}
            </For>
          </box>
          <Diagnostics diagnostics={props.metadata.diagnostics} filePath={props.input.filePath ?? ""} />
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool
          icon={icons.arrowLeft}
          pending="Preparing edit..."
          complete={props.input.filePath}
          part={props.part}
        >
          Edit {pathFormatter.format(props.input.filePath)} {input({ replaceAll: props.input.replaceAll })}
        </InlineTool>
      </Match>
    </Switch>
  )
}
