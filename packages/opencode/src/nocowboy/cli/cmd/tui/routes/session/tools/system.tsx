/**
 * Shell, background process and search tools: one-line summaries with the
 * streamed output folded behind a click.
 */

import path from "path"
import { For, Match, Show, Switch, createMemo, createSignal } from "solid-js"
import stripAnsi from "strip-ansi"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import { useSync } from "@tui/context/sync"
import { usePathFormatter } from "@tui/context/path-format"
import { icons } from "@/nocowboy/icons"
import { TodoItem } from "@/nocowboy/cli/cmd/tui/component/todo-item"
import { ShellTool } from "@/tool/shell"
import { webSearchProviderLabel, type WebSearchTool } from "@/tool/websearch"
import type { WebFetchTool } from "@/tool/webfetch"
import type { TodoWriteTool } from "@/tool/todo"
import type { BackgroundProcessTool } from "@/nocowboy/tool/background-process"
import type { SemanticSearchTool } from "@/nocowboy/tool/semantic-search"
import { BlockTool, InlineTool } from "./layout"
import { input, type ToolProps } from "./props"

export function Shell(props: ToolProps<typeof ShellTool>) {
  const { theme } = useTheme()
  const pathFormatter = usePathFormatter()
  const isRunning = createMemo(() => props.part.state.status === "running")
  const output = createMemo(() => stripAnsi(props.metadata.output?.trim() ?? ""))
  const [expanded, setExpanded] = createSignal(false)
  const lines = createMemo(() => output().split("\n"))
  const overflow = createMemo(() => lines().length > 1)
  const limited = createMemo(() => {
    if (expanded() || !overflow()) return output()
    return [...lines().slice(0, 1), "…"].join("\n")
  })

  const workdirDisplay = createMemo(() => {
    const workdir = props.input.workdir
    if (!workdir || workdir === ".") return undefined
    return pathFormatter.format(workdir)
  })

  const title = createMemo(() => {
    const desc = props.input.description ?? t("session.shellLabel")
    const wd = workdirDisplay()
    if (!wd) return `# ${desc}`
    if (desc.includes(wd)) return `# ${desc}`
    return `# ${t("session.shellTitleWithDir", { desc, dir: wd })}`
  })

  return (
    <Switch>
      <Match when={props.metadata.output !== undefined}>
        <BlockTool
          title={title()}
          part={props.part}
          spinner={isRunning()}
          onClick={overflow() ? () => setExpanded((prev) => !prev) : undefined}
        >
          <box gap={1}>
            <text fg={theme.text}>$ {props.input.command}</text>
            <Show when={output()}>
              <text fg={theme.text}>{limited()}</text>
            </Show>
            <Show when={overflow()}>
              <text fg={theme.textMuted}>
                {expanded()
                  ? icons.foldOpen + " " + t("tool.collapse")
                  : t("tool.moreLines", { count: lines().length - 1 })}
              </text>
            </Show>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="$" pending="Writing command..." complete={props.input.command} part={props.part}>
          {props.input.command}
        </InlineTool>
      </Match>
    </Switch>
  )
}

export function BackgroundProcess(props: ToolProps<typeof BackgroundProcessTool>) {
  const sync = useSync()
  const pathFormatter = usePathFormatter()
  const running = createMemo(() => props.part.state.status === "running")
  const cmd = createMemo(() => (typeof props.input.command === "string" ? props.input.command : ""))
  const action = createMemo(() => props.input.action ?? "start")
  const desc = createMemo(() => props.input.description || cmd() || props.input.id || t("session.backgroundProcess"))
  const dir = createMemo(() => {
    const raw = props.input.workdir
    if (!raw || raw === ".") return undefined
    const base = sync.path.directory
    if (!base) return pathFormatter.format(raw)
    const abs = path.resolve(base, raw)
    if (abs === base) return undefined
    return pathFormatter.format(abs)
  })
  const status = createMemo(() => {
    if (typeof props.metadata.status === "string") return props.metadata.status
    if (typeof props.metadata.count === "number") return t("session.bgRunning", { count: props.metadata.count })
    return undefined
  })
  const title = createMemo(() => {
    if (action() === "list") return t("session.bgList")
    if (action() === "logs") return t("session.bgLogs", { desc: desc() })
    if (action() === "status") return t("session.bgStatus", { desc: desc() })
    if (action() === "stop") return t("session.bgStop", { desc: desc() })
    if (action() === "restart") return t("session.bgRestart", { desc: desc() })
    return t("session.bgStart", { desc: desc() })
  })

  return (
    <InlineTool
      icon="$"
      pending="Preparing background process..."
      complete={desc()}
      spinner={running()}
      part={props.part}
    >
      {title()}
      <Show when={dir()}> in {dir()}</Show>
      <Show when={cmd()}> · $ {cmd()}</Show>
      <Show when={status()}> ({status()})</Show>
    </InlineTool>
  )
}

export function WebFetch(props: ToolProps<typeof WebFetchTool>) {
  return (
    <InlineTool icon="%" pending="Fetching from the web..." complete={props.input.url} part={props.part}>
      WebFetch {props.input.url}
    </InlineTool>
  )
}

export function WebSearch(props: ToolProps<typeof WebSearchTool>) {
  const metadata = () => props.metadata as { numResults?: number; provider?: unknown }
  return (
    <InlineTool icon={icons.provider} pending="Searching web..." complete={props.input.query} part={props.part}>
      {webSearchProviderLabel(metadata().provider)} "{props.input.query}"{" "}
      <Show when={metadata().numResults}>({metadata().numResults} results)</Show>
    </InlineTool>
  )
}

export function SemanticSearch(props: ToolProps<typeof SemanticSearchTool>) {
  const pathFormatter = usePathFormatter()
  const meta = createMemo(() => props.metadata as { results?: { length: number }[] })
  const args = createMemo(() => props.input as { query?: string; path?: string })
  const count = createMemo(() => meta().results?.length ?? 0)

  return (
    <InlineTool icon={icons.search} pending="Searching codebase..." complete={args().query} part={props.part}>
      Codebase Search "{args().query}" <Show when={args().path}>in {pathFormatter.format(args().path)} </Show>
      <Show when={count() > 0}>
        ({count()} {count() === 1 ? "result" : "results"})
      </Show>
    </InlineTool>
  )
}

export function TodoWrite(props: ToolProps<typeof TodoWriteTool>) {
  return (
    <Switch>
      <Match when={props.metadata.todos?.length}>
        <BlockTool title="# Todos" part={props.part}>
          <box>
            <For each={props.input.todos ?? []}>
              {(todo) => <TodoItem status={todo.status} content={todo.content} />}
            </For>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon={icons.settings} pending="Updating todos..." complete={false} part={props.part}>
          Updating todos...
        </InlineTool>
      </Match>
    </Switch>
  )
}
