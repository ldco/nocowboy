import type { TuiPlugin, TuiPluginApi } from "@nocowboy/plugin/tui"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import { createMemo, For, Show, createSignal } from "solid-js"
import { icons } from "@/nocowboy/icons"
import { SectionHeader } from "@/nocowboy/components/section-header"
import { t } from "@tui/context/i18n"

const id = "internal:sidebar-lsp"

function View(props: { api: TuiPluginApi }) {
  const [open, setOpen] = createSignal(true)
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
    <box>
      <SectionHeader
        title={t("sidebar.lsp")}
        count={list().length}
        collapsed={!open()}
        onToggle={list().length > 2 ? () => setOpen((value) => !value) : undefined}
        theme={theme()}
      />
      <Show when={list().length <= 2 || open()}>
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
      </Show>
    </box>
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
