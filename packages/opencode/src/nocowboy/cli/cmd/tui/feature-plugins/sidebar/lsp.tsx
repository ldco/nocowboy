import type { TuiPlugin, TuiPluginApi } from "@nocowboy/plugin/tui"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import { createMemo, For, Show } from "solid-js"
import { icons } from "@/nocowboy/icons"
import { FoldSection } from "@/nocowboy/components/fold-section"
import { t } from "@tui/context/i18n"

const id = "internal:sidebar-lsp"

function View(props: { api: TuiPluginApi }) {
  const theme = () => props.api.theme.current
  const list = createMemo(() => props.api.state.lsp())
  const off = createMemo(() => !props.api.state.config.lsp)
  const hasError = createMemo(() => list().some((item) => item.status === "error"))

  const bulletColor = () => {
    if (off()) return theme().textMuted
    if (hasError()) return theme().error
    if (list().length > 0) return theme().success
    return theme().textMuted
  }

  return (
    <FoldSection title={t("sidebar.lsp")} count={list().length} theme={theme()}>
      <Show when={list().length === 0}>
        <box flexDirection="row" gap={1}>
          <text flexShrink={0} style={{ fg: bulletColor() }}>
            {icons.bullet}
          </text>
          <text fg={theme().textMuted}>{off() ? "LSPs are disabled" : "LSPs will activate as files are read"}</text>
        </box>
      </Show>
      <For each={list()}>
        {(item) => (
          <box flexDirection="row" gap={1}>
            <text
              flexShrink={0}
              style={{
                fg: item.status === "connected" ? theme().success : theme().error,
              }}
            >
              {icons.bullet}
            </text>
            <text fg={theme().textMuted}>
              {item.id} {item.root}
            </text>
          </box>
        )}
      </For>
    </FoldSection>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 300,
    slots: {
      sidebar_content() {
        return <View api={api} />
      },
    },
  })
}

const plugin: InternalTuiPlugin = {
  id,
  tui,
}

export default plugin
