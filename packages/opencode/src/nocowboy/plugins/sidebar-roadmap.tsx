import type { TuiPlugin, TuiPluginModule, TuiThemeCurrent } from "@nocowboy/plugin/tui"
import { watch } from "node:fs"
import path from "node:path"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import { useProject } from "@tui/context/project"
import { t } from "@tui/context/i18n"
import { useDialog } from "@tui/ui/dialog"
import { useToast } from "@tui/ui/toast"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import * as Locale from "@/util/locale"
import { addHidden, type RoadmapChecklistItem } from "./roadmap-checklist-model"
import { markRoadmapItemDone, readRoadmapChecklist } from "./roadmap-checklist-source"

const id = "internal:nocowboy-sidebar-roadmap"

/**
 * How often the tab re-reads `docs/roadmap.json` while it is visible.
 *
 * `session.goal` is a push signal, but it is not guaranteed after every way an
 * item can finish (a merge archives it, a human marks it done, another process
 * edits the file). The roadmap file is the source of truth, so the checklist
 * polls it; the goal payload only supplies the current stage in between reads.
 */
const REFRESH_MS = 2_000

/** Coalesce one atomic save into one re-read. */
const WATCH_DEBOUNCE_MS = 50

/** The sidebar is a fixed 42 cells wide. */
const SIDEBAR_WIDTH = 42
/** Left + right sidebar padding, plus the scrollbox's right gutter. */
const SIDEBAR_PADDING = 5
/** Width of one icon action: "[✓]". */
const ACTION_WIDTH = 3
/** Width of the status glyph column ("▶ "). */
const ICON_WIDTH = 2
/** Cells in the compact progress bar. */
const BAR_CELLS = 16

function contentWidth(): number {
  // The tab is a child of the fixed-width sidebar shell. Budget for that
  // container, not the whole terminal, so long titles never reach the actions.
  return SIDEBAR_WIDTH - SIDEBAR_PADDING
}

function titleWidth(): number {
  // One spare cell: status glyphs such as "⊘" are ambiguous-width, so a title
  // that exactly fills the budget can still push the action out of the row.
  return Math.max(8, contentWidth() - ICON_WIDTH - ACTION_WIDTH - 2)
}

function statusIcon(status: string): string {
  if (status === "done") return "✓"
  if (status === "in_progress") return "▶"
  if (status === "blocked") return "⊘"
  return "○"
}

function statusColor(status: string, theme: TuiThemeCurrent) {
  if (status === "done") return theme.success
  if (status === "in_progress") return theme.warning
  if (status === "blocked") return theme.error
  return theme.textMuted
}

function itemTitle(item: RoadmapChecklistItem): string {
  const title = item.title?.trim()
  return title && title.length > 0 ? title : item.id
}

/**
 * One roadmap row: status glyph + title on the left, one explicit action on the
 * right. The title is truncated to the remaining width instead of wrapping into
 * the action column, so long feature names never overlap the controls.
 */
function RoadmapRow(props: {
  item: RoadmapChecklistItem
  /** `null` renders an informational row (blocked work has no done action). */
  action?: "done" | "hide" | null
  budget: number
  theme: TuiThemeCurrent
  busy?: boolean
  hover?: boolean
  onAction?: () => void
  onHover: (id?: string) => void
}) {
  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      gap={1}
      backgroundColor={props.hover ? props.theme.backgroundElement : undefined}
      onMouseOver={() => props.onHover(props.item.id)}
      onMouseOut={() => props.onHover(undefined)}
    >
      <box flexDirection="row" gap={1} flexGrow={1} flexShrink={1} minWidth={0}>
        <text flexShrink={0} fg={statusColor(props.item.status, props.theme)}>
          {statusIcon(props.item.status)}
        </text>
        <text
          flexGrow={1}
          flexShrink={1}
          wrapMode="none"
          fg={props.action === "hide" ? props.theme.textMuted : props.theme.text}
        >
          {Locale.truncate(itemTitle(props.item), props.budget)}
        </text>
      </box>
      <Show when={props.action}>
        <box flexDirection="row" flexShrink={0}>
          <Show
            when={props.busy}
            fallback={
              <text
                fg={props.action === "done" ? props.theme.success : props.theme.textMuted}
                onMouseDown={(event: any) => {
                  event?.preventDefault?.()
                  props.onAction?.()
                }}
              >
                {props.action === "done" ? "[✓]" : "[✕]"}
              </text>
            }
          >
            <text fg={props.theme.warning}>…</text>
          </Show>
        </box>
      </Show>
    </box>
  )
}

/**
 * Roadmap tab.
 *
 * The base data is the merged roadmap (`readRoadmapMerged`: active + finished),
 * not the `session.goal` payload. A feature that finishes leaves the active
 * list — and the stale goal payload cannot pull it back — because the model
 * gives the roadmap's terminal status precedence over the overlay.
 *
 * Pending rows (planned / in_progress / unknown) render under "Up next";
 * blocked rows render in their own read-only section because they are not
 * active work. The root cause of the 249/269 bug was that any status outside a
 * two-item whitelist was silently dropped, leaving only the collapsed done
 * block. Completed rows are collapsed behind "▸ Completed N" and can be pruned
 * one by one with "✕ hide"; a fixed "Show hidden (N)" control restores them.
 */
export function RoadmapChecklistView(props: {
  session_id: string
  /** False while another sidebar tab is visible; pauses polling. */
  visible?: () => boolean
}) {
  const sync = useSync()
  const project = useProject()
  const { theme } = useTheme()
  const dialog = useDialog()
  const toast = useToast()

  const [hidden, setHidden] = createSignal<string[]>([])
  const [doneOpen, setDoneOpen] = createSignal(false)
  const [busy, setBusy] = createSignal<string | undefined>()
  const [hover, setHover] = createSignal<string | undefined>()
  const [tick, setTick] = createSignal(0)

  // Refresh on mount and whenever the tab becomes visible again.
  createEffect(() => {
    if (props.visible?.() === false) return
    setTick((value) => value + 1)
  })

  // Poll the roadmap. Cleaned up with the component, so a remounted tab (or a
  // disposed headless harness) cannot leave an interval behind.
  const timer = setInterval(() => {
    if (props.visible?.() === false) return
    setTick((value) => value + 1)
  }, REFRESH_MS)
  onCleanup(() => clearInterval(timer))

  const goal = createMemo(() => sync.data.goal[props.session_id])
  const root = createMemo(() => project.instance.directory())

  // Live updates: fs.watch fires as soon as `docs/roadmap*.json` is written or
  // replaced by an editor's atomic rename. The 2s poll stays as the fallback
  // for filesystems where watch is unavailable or drops an event.
  createEffect(() => {
    const docs = path.join(root(), "docs")
    let watcher: ReturnType<typeof watch> | undefined
    let pending: ReturnType<typeof setTimeout> | undefined
    try {
      watcher = watch(docs, { persistent: false }, (_event, file) => {
        if (file && !String(file).includes("roadmap")) return
        if (pending) clearTimeout(pending)
        pending = setTimeout(() => {
          pending = undefined
          setTick((value) => value + 1)
        }, WATCH_DEBOUNCE_MS)
      })
      watcher.on("error", () => {
        watcher?.close()
        watcher = undefined
      })
    } catch {
      // Missing docs/ directory or an OS without watch support: polling covers it.
    }
    onCleanup(() => {
      if (pending) clearTimeout(pending)
      watcher?.close()
    })
  })

  const result = createMemo(() => {
    // `tick` is read here on purpose: it is the refresh trigger for the file
    // read, while `goal`, `root` and `hidden` are the other inputs.
    void tick()
    return readRoadmapChecklist(root(), goal(), hidden())
  })
  const checklist = createMemo(() => result().checklist)
  const items = createMemo(() => checklist()?.active ?? [])
  const blocked = createMemo(() => checklist()?.blocked ?? [])
  const done = createMemo(() => checklist()?.done ?? [])
  const budget = titleWidth()
  const filledCells = createMemo(() => Math.round(((checklist()?.percent ?? 0) / 100) * BAR_CELLS))

  function confirmDone(item: RoadmapChecklistItem) {
    dialog.replace(() => (
      <DialogConfirm
        title={t("roadmap.markDoneTitle")}
        message={t("roadmap.markDoneMessage", { id: item.id })}
        onConfirm={() => markDone(item.id)}
      />
    ))
  }

  function markDone(itemID: string) {
    setBusy(itemID)
    try {
      const marked = markRoadmapItemDone(root(), itemID)
      if (marked.ok) {
        toast.show({
          variant: "success",
          title: t("roadmap.title"),
          message: t("roadmap.markedDone", { id: itemID }),
        })
        return
      }
      toast.show({
        variant: "error",
        title: t("roadmap.title"),
        message: marked.error ?? t("roadmap.markFailed", { id: itemID }),
      })
    } catch (error: any) {
      toast.show({
        variant: "error",
        title: t("roadmap.title"),
        message: error?.message ?? t("roadmap.markFailed", { id: itemID }),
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

  function resetHidden() {
    setHidden([])
  }

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <box flexDirection="row" justifyContent="space-between" alignItems="center" flexShrink={0}>
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          {t("roadmap.title")}
        </text>
        <Show when={checklist()?.progress}>
          <text fg={theme.textMuted}>{checklist()!.progress}</text>
        </Show>
      </box>

      <Show
        when={checklist()}
        fallback={
          <text fg={theme.textMuted} wrapMode="word">
            {t("roadmap.unavailable")}
          </text>
        }
      >
        <Show
          when={checklist()!.total > 0}
          fallback={
            <text fg={theme.textMuted} wrapMode="word">
              {t("roadmap.empty")}
            </text>
          }
        >
          <box flexDirection="row" gap={1} alignItems="center" flexShrink={0} paddingTop={1}>
            <text fg={theme.success} wrapMode="none">
              {"█".repeat(filledCells())}
              <span style={{ fg: theme.textMuted }}>{"░".repeat(BAR_CELLS - filledCells())}</span>
            </text>
            <text fg={theme.textMuted} wrapMode="none">
              {checklist()!.percent}%
            </text>
          </box>

          <Show when={checklist()!.stage}>
            <text fg={theme.warning} wrapMode="none">
              ▶ {Locale.truncate(checklist()!.stage!, contentWidth() - 2)}
            </text>
          </Show>

          <scrollbox flexGrow={1} minHeight={0} paddingRight={1}>
            <box flexDirection="column">
              <Show when={items().length > 0}>
                <text fg={theme.textMuted} paddingTop={1} attributes={TextAttributes.BOLD}>
                  {t("roadmap.upNext")} · {items().length}
                </text>
                <For each={items()}>
                  {(item) => (
                    <RoadmapRow
                      item={item}
                      action="done"
                      budget={budget}
                      theme={theme}
                      busy={busy() === item.id}
                      hover={hover() === item.id}
                      onHover={setHover}
                      onAction={() => confirmDone(item)}
                    />
                  )}
                </For>
              </Show>

              <Show when={items().length === 0}>
                <text fg={theme.textMuted} paddingTop={1} wrapMode="word">
                  {t("roadmap.noActive")}
                </text>
              </Show>

              <Show when={blocked().length > 0}>
                <text fg={theme.textMuted} paddingTop={1} attributes={TextAttributes.BOLD}>
                  {t("roadmap.blocked")} · {blocked().length}
                </text>
                <For each={blocked()}>
                  {(item) => (
                    <RoadmapRow
                      item={item}
                      budget={budget}
                      theme={theme}
                      hover={hover() === item.id}
                      onHover={setHover}
                    />
                  )}
                </For>
              </Show>

              <Show when={checklist()!.doneTotal > 0}>
                <box paddingTop={1}>
                  <text
                    fg={theme.textMuted}
                    onMouseDown={(event: any) => {
                      event?.preventDefault?.()
                      setDoneOpen((value) => !value)
                    }}
                  >
                    {doneOpen() ? "▾" : "▸"} {t("roadmap.completed", { count: checklist()!.doneTotal })}
                  </text>
                </box>
                <Show when={doneOpen()}>
                  <For each={done()}>
                    {(item) => (
                      <RoadmapRow
                        item={item}
                        action="hide"
                        budget={budget}
                        theme={theme}
                        hover={hover() === item.id}
                        onHover={setHover}
                        onAction={() => hide(item.id)}
                      />
                    )}
                  </For>
                </Show>
              </Show>
            </box>
          </scrollbox>

          <box flexDirection="column" flexShrink={0} paddingTop={1}>
            <Show when={hidden().length > 0}>
              <text
                fg={theme.accent}
                wrapMode="none"
                onMouseDown={(event: any) => {
                  event?.preventDefault?.()
                  resetHidden()
                }}
              >
                ⇱ {t("roadmap.showHidden", { count: hidden().length })}
              </text>
            </Show>
            <text fg={theme.textMuted} wrapMode="none">
              [✓] {t("roadmap.doneAction")}  [✕] {t("roadmap.hideAction")}
            </text>
          </box>
        </Show>
      </Show>
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 390,
    slots: {
      sidebar_roadmap(_ctx, props) {
        return <RoadmapChecklistView session_id={props.session_id} visible={props.visible} />
      },
    },
  })
}

const plugin: TuiPluginModule & { id: string } = {
  id,
  tui,
}

export default plugin
