import type { TuiPlugin, TuiPluginApi } from "@nocowboy/plugin/tui"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import { createMemo, For, Show, createSignal } from "solid-js"
import { TodoItem } from "@/nocowboy/cli/cmd/tui/component/todo-item"
import { t } from "@tui/context/i18n"
import { SectionHeader } from "@/nocowboy/components/section-header"

const id = "internal:sidebar-todo"

function View(props: { api: TuiPluginApi; session_id: string }) {
  const [open, setOpen] = createSignal(true)
  const theme = () => props.api.theme.current
  const list = createMemo(() => props.api.state.session.todo(props.session_id))
  const show = createMemo(() => list().length > 0)

  return (
    <Show when={show()}>
      <box>
        <SectionHeader
          title={t("sidebar.todo")}
          count={list().length}
          collapsed={!open()}
          onToggle={list().length > 2 ? () => setOpen((value) => !value) : undefined}
          theme={theme()}
        />
        <Show when={list().length <= 2 || open()}>
          <For each={list()}>{(item) => <TodoItem status={item.status} content={item.content} />}</For>
        </Show>
      </box>
    </Show>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 400,
    slots: {
      sidebar_roadmap_tasks(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: InternalTuiPlugin = {
  id,
  tui,
}

export default plugin
