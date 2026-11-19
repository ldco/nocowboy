/**
 * One tool call renders through exactly one panel: the tool id picks the
 * component, everything unknown falls back to a generic row.
 */

import { Match, Show, Switch, createMemo } from "solid-js"
import { useSync } from "@tui/context/sync"
import { ShellID } from "@/tool/shell/id"
import { Suggest } from "@/nocowboy/suggestion/tui/render"
import type { AssistantMessage, ToolPart } from "@nocowboy/sdk/v2"
import { use } from "../context"
import { BlockTool, InlineTool } from "./layout"
import { Glob, Grep, Read } from "./read"
import { Edit, Write } from "./write"
import { ApplyPatch, Diagnostics } from "./patch"
import { BackgroundProcess, SemanticSearch, Shell, TodoWrite, WebFetch, WebSearch } from "./system"
import { Commit, GenericTool, Skill, Worktree } from "./agent"
import { Question, Task } from "./task"

export function ToolPart(props: { last: boolean; part: ToolPart; message: AssistantMessage }) {
  const ctx = use()
  const sync = useSync()

  // Hide tool if showDetails is false and tool completed successfully
  const shouldHide = createMemo(() => {
    if (ctx.showDetails()) return false
    // Long operations are the exception: their result is the answer the user
    // asked for (merge SHA, commit SHA, failure reason). Hiding them turned a
    // 60-second stream into "it vanished".
    if (props.part.tool === "worktree" || props.part.tool === "commit") return false
    if (props.part.state.status !== "completed") return false
    return true
  })

  const toolprops = {
    get metadata() {
      return props.part.state.status === "pending" ? {} : (props.part.state.metadata ?? {})
    },
    get input() {
      return props.part.state.input ?? {}
    },
    get output() {
      return props.part.state.status === "completed" ? props.part.state.output : undefined
    },
    get permission() {
      const permissions = sync.data.permission[props.message.sessionID] ?? []
      const permissionIndex = permissions.findIndex((x) => x.tool?.callID === props.part.callID)
      return permissions[permissionIndex]
    },
    get tool() {
      return props.part.tool
    },
    get part() {
      return props.part
    },
  }

  return (
    <Show when={!shouldHide()}>
      <Switch>
        <Match when={props.part.tool === ShellID.ToolID}>
          <Shell {...toolprops} />
        </Match>
        <Match when={props.part.tool === "glob"}>
          <Glob {...toolprops} />
        </Match>
        <Match when={props.part.tool === "read"}>
          <Read {...toolprops} />
        </Match>
        <Match when={props.part.tool === "grep"}>
          <Grep {...toolprops} />
        </Match>
        <Match when={props.part.tool === "background_process"}>
          <BackgroundProcess {...toolprops} />
        </Match>
        <Match when={props.part.tool === "semantic_search"}>
          <SemanticSearch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "webfetch"}>
          <WebFetch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "websearch"}>
          <WebSearch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "write"}>
          <Write {...toolprops} />
        </Match>
        <Match when={props.part.tool === "edit"}>
          <Edit {...toolprops} />
        </Match>
        <Match when={props.part.tool === "task"}>
          <Task {...toolprops} />
        </Match>
        <Match when={props.part.tool === "apply_patch"}>
          <ApplyPatch {...toolprops} />
        </Match>
        <Match when={props.part.tool === "todowrite"}>
          <TodoWrite {...toolprops} />
        </Match>
        <Match when={props.part.tool === "question"}>
          <Question {...toolprops} />
        </Match>
        <Match when={props.part.tool === "suggest"}>
          {/* The decision renders through the shared question picker in the footer. */}
          <Suggest {...toolprops} InlineTool={InlineTool} BlockTool={BlockTool} />
        </Match>
        <Match when={props.part.tool === "skill"}>
          <Skill {...toolprops} />
        </Match>
        <Match when={props.part.tool === "worktree"}>
          <Worktree {...toolprops} />
        </Match>
        <Match when={props.part.tool === "commit"}>
          <Commit {...toolprops} />
        </Match>
        <Match when={true}>
          <GenericTool {...toolprops} />
        </Match>
      </Switch>
    </Show>
  )
}
