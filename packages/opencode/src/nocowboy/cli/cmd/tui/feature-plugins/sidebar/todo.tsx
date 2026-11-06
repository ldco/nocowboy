import type { TuiPlugin, TuiPluginApi } from "@nocowboy/plugin/tui"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import { createMemo, For, Show } from "solid-js"
import { TodoItem } from "@/nocowboy/cli/cmd/tui/component/todo-item"
import { t } from "@tui/context/i18n"
import { FoldSection } from "@/nocowboy/components/fold-section"

const id = "internal:sidebar-todo"

function View(props: { api: TuiPluginApi; session_id: string }) {
  const theme = () => props.api.theme.current
  const list = createMemo(() => props.api.state.session.todo(props.session_id))
  const show = createMemo(() => list().length > 0)

  return (
    <Show when={show()}>
      <FoldSection title={t("sidebar.todo")} count={list().length} theme={theme()}>
        <For each={list()}>{(item) => <TodoItem status={item.status} content={item.content} />}</For>
      </FoldSection>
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
