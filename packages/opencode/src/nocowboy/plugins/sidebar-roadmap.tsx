import type { TuiPlugin, TuiPluginApi, TuiPluginModule } from "@nocowboy/plugin/tui"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { useSync } from "@tui/context/sync"
import { useProject } from "@tui/context/project"
import { TodoItem } from "@/nocowboy/cli/cmd/tui/component/todo-item"
import {
  addHidden,
  type RoadmapChecklistItem,
} from "./roadmap-checklist-model"
import { markRoadmapItemDone, readRoadmapChecklist } from "./roadmap-checklist-source"

const id = "internal:nocowboy-sidebar-roadmap"

/**
 * How often the section re-reads `docs/roadmap.json` while it is mounted.
 *
 * `session.goal` is a push signal, but it is not guaranteed after every way an
 * item can finish (a merge archives it, a human marks it done, another process
 * edits the file). The roadmap file is the source of truth, so the checklist
 * polls it; the goal payload only supplies the current stage in between reads.
 */
const REFRESH_MS = 2_000

/**
 * Sidebar "Roadmap" section.
 *
 * The base data is the merged roadmap (`readRoadmapMerged`: active + finished),
 * not the `session.goal` payload. A feature that finishes leaves the active
 * list — and the stale goal payload cannot pull it back — because the model
 * gives the roadmap's terminal status precedence over the overlay.
 *
 * Active items carry two explicit actions, distinct from the done block's
 * disclosure control:
 *   - "✓ done" writes the terminal status and archives the feature through the
 *     real roadmap path (`markFeatureDone` -> `archiveTerminalFeatures`);
 *   - "✕ hide" removes the row from this view only; it never edits the roadmap.
 *
 * The done block is collapsed to "✓ done N" and can be expanded, which is the
 * only remaining ▼/▶ affordance.
 */
export function RoadmapChecklistView(props: { api: TuiPluginApi; session_id: string }) {
  const sync = useSync()
  const project = useProject()
  const theme = () => props.api.theme.current

  const [hidden, setHidden] = createSignal<string[]>([])
  const [doneOpen, setDoneOpen] = createSignal(false)
  const [busy, setBusy] = createSignal<string | undefined>()
  const [tick, setTick] = createSignal(0)

  // Poll the roadmap. Cleaned up with the component, so a remounted sidebar
  // (or a disposed headless harness) cannot leave an interval behind.
  const timer = setInterval(() => setTick((value) => value + 1), REFRESH_MS)
  onCleanup(() => clearInterval(timer))

  const goal = createMemo(() => sync.data.goal[props.session_id])
  const root = createMemo(() => project.instance.directory())
  const result = createMemo(() => {
    // `tick` is read here on purpose: it is the refresh trigger for the file
    // read, while `goal`, `root` and `hidden` are the other inputs.
    void tick()
    return readRoadmapChecklist(root(), goal(), hidden())
  })
  const checklist = createMemo(() => result().checklist)
  const items = createMemo(() => checklist()?.active ?? [])
  const done = createMemo(() => checklist()?.done ?? [])
  const show = createMemo(() => {
    const list = checklist()
    if (!list) return false
    return list.active.length > 0 || list.done.length > 0 || list.stage !== undefined
  })

  function confirmDone(item: RoadmapChecklistItem) {
    const DialogConfirm = props.api.ui.DialogConfirm
    props.api.ui.dialog.replace(() => (
      <DialogConfirm
        title="Mark done"
        message={`Mark "${item.id}" done and archive it? This updates docs/roadmap.json.`}
        onConfirm={() => markDone(item.id)}
      />
    ))
  }

  function markDone(itemID: string) {
    setBusy(itemID)
    try {
      const marked = markRoadmapItemDone(root(), itemID)
      if (marked.ok) {
        props.api.ui.toast({ variant: "success", title: "Roadmap", message: `Marked ${itemID} done` })
        return
      }
      props.api.ui.toast({
        variant: "error",
        title: "Roadmap",
        message: marked.error ?? `Could not mark ${itemID} done`,
      })
    } catch (error: any) {
      props.api.ui.toast({
        variant: "error",
        title: "Roadmap",
        message: error?.message ?? `Could not mark ${itemID} done`,
      })
    } finally {
      setBusy(undefined)
      // Refresh even on failure: the write may have landed before an archive
      // warning, and the list must show what the roadmap actually says.
      setTick((value) => value + 1)
    }
  }

  function hide(itemID: string) {
    setHidden((current) => addHidden(current, itemID))
  }

  // The root <box> is unconditional: the slot registry relies on a stable root
  // node per plugin, and gating the whole tree on <Show> breaks the mount.
  return (
    <box>
      <Show when={show()}>
        <box>
          <box flexDirection="row" gap={1}>
            <text fg={theme().text}>
              <b>Roadmap</b>
            </text>
            <Show when={checklist()?.progress}>
              <text fg={theme().textMuted}>{checklist()!.progress}</text>
            </Show>
          </box>
          <Show when={checklist()?.stage}>
            <text fg={theme().warning} wrapMode="none">
              ▶ {checklist()!.stage}
            </text>
          </Show>
          <For each={items()}>
            {(item) => (
              <box flexDirection="row" gap={1}>
                <box flexGrow={1} flexShrink={1}>
                  <TodoItem status={item.status} content={item.id} />
                </box>
                <Show when={busy() !== item.id} fallback={<text fg={theme().textMuted}>…</text>}>
                  <text fg={theme().success} onMouseDown={() => confirmDone(item)}>
                    ✓ done
                  </text>
                  <text fg={theme().textMuted} onMouseDown={() => hide(item.id)}>
                    ✕ hide
                  </text>
                </Show>
              </box>
            )}
          </For>
          <Show when={done().length > 0}>
            <text fg={theme().textMuted} onMouseDown={() => setDoneOpen((value) => !value)}>
              {doneOpen() ? "▾" : "▸"} {checklist()!.doneLabel}
            </text>
            <Show when={doneOpen()}>
              <For each={done()}>{(item) => <TodoItem status="completed" content={item.id} />}</For>
            </Show>
          </Show>
        </box>
      </Show>
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 390,
    slots: {
      sidebar_content(_ctx, props) {
        return <RoadmapChecklistView api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: TuiPluginModule & { id: string } = {
  id,
  tui,
}

export default plugin
