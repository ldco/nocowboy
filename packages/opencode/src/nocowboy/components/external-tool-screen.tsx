/**
 * Git / DB / API screens host an external TUI *inside* NoCowboy.
 *
 * The screen resolves the tool on PATH, then renders its PTY output in an
 * embedded xterm grid (`EmbeddedTerminal`). The NoCowboy chrome stays visible:
 * the tab header, the tab bar, the sidebar and every other panel keep their
 * place. Ctrl+\ returns to the tabs; the child keeps its own keys.
 *
 * Nothing is bundled: a missing binary gets a per-platform install command.
 */
import { createMemo, createSignal, onMount, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useProject } from "@tui/context/project"
import { useTheme } from "@tui/context/theme"
import { t, type T } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { useScreen } from "@/nocowboy/components/nocowboy-bars"
import { SCREEN_LABEL_KEYS } from "@/nocowboy/ui/input-port"
import { EmbeddedTerminal } from "@/nocowboy/components/embedded-terminal"
import { lazysqlClickKey } from "@/nocowboy/terminal/lazysql"
import type { ToolScreen } from "@/nocowboy/external-tools/presets"
import { installCommands, platformOf, resolveScreen, type ToolContext } from "@/nocowboy/external-tools/presets"

function context(root: string): ToolContext {
  const dbUrl = process.env["NOCOWBOY_DATABASE_URL"] || process.env["DATABASE_URL"]
  const dbFile = process.env["NOCOWBOY_DB_FILE"]
  const collection = process.env["NOCOWBOY_API_COLLECTION"]
  return {
    root,
    db: { url: dbUrl || undefined, file: dbFile || undefined },
    api: { collection: collection || undefined },
  }
}

export type ExternalToolScreenProps = {
  screen: ToolScreen
  /** Test seam: override PATH lookup. */
  lookup?: (bin: string) => string | null | undefined
  /** Test seam: replace the PTY spawner. */
  spawn?: typeof import("#pty").spawn
}

export function ExternalToolScreen(props: ExternalToolScreenProps) {
  const project = useProject()
  const { theme } = useTheme()
  const tabs = useScreen()

  const root = createMemo(() => project.instance.directory())
  const [resolution, setResolution] = createSignal<ReturnType<typeof resolveScreen> | undefined>(undefined)

  const found = createMemo(() => {
    const current = resolution()
    return current?.status === "found" ? current : undefined
  })
  const missing = createMemo(() => {
    const current = resolution()
    return current?.status === "missing" ? current : undefined
  })
  const install = createMemo(() => {
    const current = missing()
    if (!current) return undefined
    const platform = platformOf()
    return { platform, command: installCommands(current.tool)[platform] }
  })

  onMount(() => setResolution(resolveScreen(props.screen, context(root()), props.lookup)))

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" justifyContent="space-between" alignItems="center" flexShrink={0}>
        <box flexDirection="row" gap={1} alignItems="center">
          <text fg={theme.text} attributes={TextAttributes.BOLD}>
            {t(SCREEN_LABEL_KEYS[props.screen] as Parameters<T>[0])}
          </text>
          <Show when={found()}>
            {(current) => (
              <text fg={theme.textMuted}>
                {current().tool.label} · {current().tool.license}
              </text>
            )}
          </Show>
        </box>
        <Show when={found()}>
          <text fg={theme.textMuted} wrapMode="none">
            {t("external.detachHint")}
          </text>
        </Show>
      </box>

      <Show when={found()}>
        {(current) => (
          <EmbeddedTerminal
            command={current().bin}
            args={current().args}
            cwd={root()}
            spawn={props.spawn}
            clickKey={props.screen === "db" && current().tool.id === "lazysql" ? lazysqlClickKey : undefined}
            wheelKeys={props.screen === "git"}
            onDetach={() => tabs.setScreen("chat")}
          />
        )}
      </Show>

      <Show when={missing()}>
        {(current) => (
          <box flexDirection="column" paddingTop={1} gap={1}>
            <text fg={theme.warning}>
              {icons.xmark} {t("external.missing")}
            </text>
            <text fg={theme.textMuted}>{t("external.install")}</text>
            <Show when={install()}>
              {(info) => (
                <text fg={theme.text} selectable>
                  {info().command}
                </text>
              )}
            </Show>
            <text fg={theme.textMuted}>
              {current().tool.label} · {current().tool.license}
            </text>
            <text fg={theme.textMuted} selectable>
              {current().tool.url}
            </text>
            <text fg={theme.textMuted}>{t("external.afterInstall")}</text>
          </box>
        )}
      </Show>
    </box>
  )
}
