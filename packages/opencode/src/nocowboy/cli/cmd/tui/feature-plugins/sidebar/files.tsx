import type { TuiPlugin, TuiPluginApi } from "@nocowboy/plugin/tui"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import { createMemo } from "solid-js"
import { ChangedFilesSummary } from "@/nocowboy/cli/cmd/tui/component/changed-files"

const id = "internal:sidebar-files"

/**
 * Info keeps one compact line; the full, clickable list lives in the `changed`
 * sidebar tab (`routes/session/sidebar.tsx`). Previously this section was an
 * expandable >2 entry list, which overloaded the Info tab.
 */
function View(props: { api: TuiPluginApi; session_id: string }) {
  const list = createMemo(() => props.api.state.session.diff(props.session_id))

  return <ChangedFilesSummary files={list()} theme={props.api.theme.current} />
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 500,
    slots: {
      sidebar_content(_ctx, props) {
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
