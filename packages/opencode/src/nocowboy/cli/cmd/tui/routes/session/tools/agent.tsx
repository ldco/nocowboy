/**
 * Long-running maintenance tools: a worktree merge, a commit, a skill load and
 * the generic fallback for anything without its own panel.
 */

import { For, Match, Show, Switch, createMemo, createSignal, onMount } from "solid-js"
import stripAnsi from "strip-ansi"
import { useRoute } from "@tui/context/route"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import { Locale } from "@/util/locale"
import { icons } from "@/nocowboy/icons"
import { useWorktreeProgress, useOperationProgress } from "@/nocowboy/components/worktree-progress"
import type { ToolPart } from "@nocowboy/sdk/v2"
import type { TaskTool } from "@/tool/task"
import type { QuestionTool } from "@/tool/question"
import type { SkillTool } from "@/tool/skill"
import { use } from "../context"
import { BlockTool, InlineTool } from "./layout"
import { input, type ToolProps } from "./props"

export function Worktree(props: ToolProps<any>) {
  const { theme } = useTheme()
  const running = createMemo(() => props.part.state.status === "running")
  const progress = useWorktreeProgress({
    input: () => (props.input ?? {}) as Record<string, unknown>,
    metadata: () => (props.metadata ?? {}) as Record<string, unknown>,
    running,
  })

  return (
    <BlockTool
      title={progress.title()}
      part={props.part}
      spinner={running()}
      onClick={progress.overflow() ? progress.toggle : undefined}
    >
      <box gap={1}>
        <text fg={theme.textMuted}>
          {progress.status()}
          {progress.elapsed() ? ` · ${progress.elapsed()}` : ""}
        </text>
        <Show when={progress.visible()}>
          <text fg={theme.text}>{progress.visible()}</text>
        </Show>
        <Show when={progress.overflow()}>
          <text fg={theme.textMuted}>
            {progress.expanded() ? t("tool.collapse") : t("tool.moreLines", { count: progress.lines().length })}
          </text>
        </Show>
        <Show when={progress.conflicts().length > 0}>
          <text fg={theme.error}>
            {t("tool.worktree.conflict")}: {progress.conflicts().join(", ")}
          </text>
        </Show>
        <Show when={running()}>
          <text fg={theme.textMuted}>{t("tool.worktree.hint.cancel")}</text>
        </Show>
        <Show when={!running() && progress.meta().ok === false}>
          <text fg={theme.textMuted}>{t("tool.worktree.hint.retry")}</text>
        </Show>
        <Show when={progress.verbosity() !== "min" && progress.meta().logPath}>
          <text fg={theme.textMuted}>{t("tool.worktree.hint.log", { path: progress.meta().logPath! })}</text>
        </Show>
      </box>
    </BlockTool>
  )
}

export function Commit(props: ToolProps<any>) {
  const { theme } = useTheme()
  const running = createMemo(() => props.part.state.status === "running")
  const op = useOperationProgress({
    metadata: () => (props.metadata ?? {}) as Record<string, unknown>,
    running,
  })
  const failed = createMemo(() => op.meta().ok === false)
  const status = createMemo(() => {
    if (running()) return t("tool.commit.running")
    return failed() ? t("tool.commit.failed") : t("tool.commit.done")
  })

  return (
    <BlockTool
      title={t("tool.commit.title")}
      part={props.part}
      spinner={running()}
      onClick={op.overflow() ? op.toggle : undefined}
    >
      <box gap={1}>
        <text fg={failed() && !running() ? theme.error : theme.textMuted}>
          {status()}
          {op.elapsed() ? ` · ${op.elapsed()}` : ""}
        </text>
        <Show when={op.visible()}>
          <text fg={theme.text}>{op.visible()}</text>
        </Show>
        <Show when={op.overflow()}>
          <text fg={theme.textMuted}>{op.expanded() ? "collapse" : `${op.lines().length} lines`}</text>
        </Show>
      </box>
    </BlockTool>
  )
}

export function GenericTool(props: ToolProps<any>) {
  const { theme } = useTheme()
  const ctx = use()
  // Live metadata wins over the final output: an unknown tool that streams
  // progress must not render as a silent gear row while it runs.
  const output = createMemo(() => {
    const live = (props.metadata as Record<string, unknown> | undefined)?.progress
    const current = (props.metadata as Record<string, unknown> | undefined)?.output
    const value = typeof live === "string" ? live : typeof current === "string" ? current : props.output
    return stripAnsi(value?.trim() ?? "")
  })
  const [expanded, setExpanded] = createSignal(false)
  const lines = createMemo(() => output().split("\n"))
  const maxLines = 1
  const overflow = createMemo(() => lines().length > maxLines)
  const limited = createMemo(() => {
    if (expanded() || !overflow()) return output()
    return [...lines().slice(0, maxLines), "…"].join("\n")
  })

  return (
    <Show
      when={output() && ctx.showGenericToolOutput()}
      fallback={
        <InlineTool icon={icons.settings} pending="Writing command..." complete={true} part={props.part}>
          {props.tool} {input(props.input)}
        </InlineTool>
      }
    >
      <BlockTool
        title={`# ${props.tool} ${input(props.input)}`}
        part={props.part}
        spinner={props.part.state.status === "running"}
        onClick={overflow() ? () => setExpanded((prev) => !prev) : undefined}
      >
        <box gap={1}>
          <text fg={theme.text}>{limited()}</text>
          <Show when={overflow()}>
            <text fg={theme.textMuted}>
              {expanded()
                ? icons.foldOpen + " " + t("tool.collapse")
                : t("tool.moreLines", { count: lines().length - 1 })}
            </text>
          </Show>
        </box>
      </BlockTool>
    </Show>
  )
}

export function Skill(props: ToolProps<typeof SkillTool>) {
  return (
    <InlineTool icon={icons.arrowRight} pending="Loading skill..." complete={props.input.name} part={props.part}>
      Skill "{props.input.name}"
    </InlineTool>
  )
}
