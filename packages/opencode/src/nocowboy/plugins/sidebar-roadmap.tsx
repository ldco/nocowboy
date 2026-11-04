import type { TuiPlugin, TuiPluginModule, TuiThemeCurrent } from "@nocowboy/plugin/tui"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import { useProject } from "@tui/context/project"
import { useSDK } from "@tui/context/sdk"
import { t } from "@tui/context/i18n"
import { useDialog } from "@tui/ui/dialog"
import { useToast } from "@tui/ui/toast"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import * as Locale from "@/util/locale"
import { addHidden, type RoadmapChecklistItem } from "./roadmap-checklist-model"
import { markRoadmapItemDone, readRoadmapChecklist } from "./roadmap-checklist-source"
import { createRoadmapRevision } from "./roadmap-live"
import { icons, spinnerFrame } from "@/nocowboy/icons"
import { SectionHeader } from "@/nocowboy/components/section-header"

const id = "internal:nocowboy-sidebar-roadmap"

/** The sidebar is a fixed 42 cells wide. */
const SIDEBAR_WIDTH = 42
/** Left + right sidebar padding, plus the scrollbox's right gutter. */
const SIDEBAR_PADDING = 5
/** Width of one action control: "[→]" (two cells in the ASCII `[->]` tier). */
const ACTION_WIDTH = 4
/** Width of the status glyph column ("▶ "). */
const ICON_WIDTH = 2
/** Cells in the compact progress bar. */
const BAR_CELLS = 16
/** Spinner frame cadence while at least one item is running. */
const SPINNER_MS = 120

function contentWidth(): number {
  // The tab is a child of the fixed-width sidebar shell. Budget for that
  // container, not the whole terminal, so long titles never reach the actions.
  return SIDEBAR_WIDTH - SIDEBAR_PADDING
}

function titleWidth(): number {
  // One spare cell: some status glyphs are ambiguous-width, so a title that
  // exactly fills the budget can still push the action out of the row.
  return Math.max(8, contentWidth() - ICON_WIDTH - ACTION_WIDTH - 2)
}

/**
 * Status glyphs come from the item's single phase. `⊘` and friends are missing
 * from common terminal fonts and render as "?", so a blocked queued row uses
 * an ASCII "!" that every font has. A running item gets an animated one-cell
 * spinner — a static arrow read as "queued" and hid the fact that several
 * workers can run at once. A check is reserved for `done`: no pending row is
 * ever allowed to look completed.
 */
function statusIcon(item: RoadmapChecklistItem, tick: number): string {
  if (item.unknown) return icons.warning
  if (item.status === "done") return icons.check
  if (item.status === "in_review") return icons.pending
  if (item.status === "in_progress") return spinnerFrame(tick)
  if (item.status === "blocked") return "!"
  return icons.disconnected
}

function statusColor(item: RoadmapChecklistItem, theme: TuiThemeCurrent) {
  if (item.unknown) return theme.error
  if (item.status === "done") return theme.success
  // Blue is deliberately neither "running" (yellow) nor "done" (green): an
  // in-review item is finished work that the audit has not accepted yet.
  if (item.status === "in_review") return theme.info
  if (item.status === "in_progress") return theme.warning
  if (item.status === "blocked") return theme.error
  return theme.textMuted
}

function itemTitle(item: RoadmapChecklistItem): string {
  const title = item.title?.trim()
  const base = title && title.length > 0 ? title : item.id
  // An unknown status is not queued work, but the raw value is the only thing
  // that tells the user what to fix in docs/roadmap.json.
  return item.statusUnknown ? `${base} (${item.statusUnknown})` : base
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
  /** Current spinner frame; only read for `in_progress` rows. */
  spin: number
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
        <text flexShrink={0} fg={statusColor(props.item, props.theme)}>
          {statusIcon(props.item, props.spin)}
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
                {/* "Advance to done", not a check: a check here made every
                    queued and running row read as completed. */}
                {props.action === "done" ? `[${icons.arrowRight}]` : `[${icons.xmark}]`}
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
 * Running items render under "In progress" and the rest of the pending work
 * under "Queued"; blocked rows render in their own read-only section because
 * they are not active work. The root cause of the 249/269 bug was that any status outside a
 * two-item whitelist was silently dropped, leaving only the collapsed done
 * block. Blocked and Completed are the same kind of element: a fold marker with
 * the count, expanded rows underneath. Blocked starts open — visibility of
 * pending work is the invariant — and folds only if the user asks. Completed
 * starts closed and can be pruned one by one with "✕ hide"; "Show hidden (N)"
 * restores them.
 */
export function RoadmapChecklistView(props: {
  session_id: string
  /** False while another sidebar tab is visible; pauses polling. */
  visible?: () => boolean
}) {
  const sync = useSync()
  const project = useProject()
  const sdk = useSDK()
  const { theme } = useTheme()
  const dialog = useDialog()
  const toast = useToast()

  const [hidden, setHidden] = createSignal<string[]>([])
  const [doneOpen, setDoneOpen] = createSignal(false)
  // Every counted section folds the same way — one SectionHeader component, so
  // "In progress", "Queued", "Blocked" and "Completed" can never drift apart.
  const [runningOpen, setRunningOpen] = createSignal(true)
  const [reviewOpen, setReviewOpen] = createSignal(true)
  const [queuedOpen, setQueuedOpen] = createSignal(true)
  // Blocked is its own counted state: visible, but never presented as work the
  // run will pick up. It starts open so nothing is hidden behind a fold.
  const [blockedOpen, setBlockedOpen] = createSignal(true)
  const [busy, setBusy] = createSignal<string | undefined>()
  const [hover, setHover] = createSignal<string | undefined>()
  const [auditBusy, setAuditBusy] = createSignal(false)

  const goal = createMemo(() => sync.data.goal[props.session_id])
  const root = createMemo(() => project.instance.directory())
  const live = createRoadmapRevision({ root, visible: props.visible })

  const result = createMemo(() => {
    // `live.revision` is read here on purpose: it is the refresh trigger for
    // the file read, while `goal`, `root` and `hidden` are the other inputs.
    void live.revision()
    return readRoadmapChecklist(root(), goal(), hidden())
  })
  const checklist = createMemo(() => result().checklist)
  const review = createMemo(() => checklist()?.review ?? [])
  const running = createMemo(() => checklist()?.running ?? [])
  const queued = createMemo(() => checklist()?.queued ?? [])
  const items = createMemo(() => checklist()?.active ?? [])
  const blocked = createMemo(() => checklist()?.blocked ?? [])
  const done = createMemo(() => checklist()?.done ?? [])
  const invalid = createMemo(() => checklist()?.invalid ?? [])
  // The four counted states must add up to the same total the header prints.
  // `balanced` is computed in the pure model, so this banner can never disagree
  // with the data it warns about.
  const accounted = createMemo(
    () =>
      (checklist()?.doneTotal ?? 0) +
      review().length +
      running().length +
      queued().length +
      blocked().length,
  )
  const budget = titleWidth()
  const filledCells = createMemo(() => Math.round(((checklist()?.percent ?? 0) / 100) * BAR_CELLS))

  // The reason an item is still in review: the last failing audit's tail. It
  // comes from the durable review trail in docs/roadmap.json, not from a local
  // toast, so a restarted TUI still explains the wait.
  const auditFailure = createMemo(() => {
    const trails = review()
      .map((item) => item.review)
      .filter((trail): trail is NonNullable<typeof trail> => !!trail && trail.audit?.ok === false)
      .sort((a, b) => String(b.audit?.at ?? b.failed_at ?? "").localeCompare(String(a.audit?.at ?? a.failed_at ?? "")))
    const reason = trails[0]?.audit?.error?.trim().split("\n").filter(Boolean).at(-1)
    return reason
  })

  async function startAudit() {
    if (auditBusy()) return
    // The audit runs in the trunk and would skip the verify directives of an
    // in-progress item, which is exactly how a false PASS is produced. Refuse
    // and say why instead of letting the server reject it silently.
    if (running().length > 0) {
      toast.show({
        variant: "error",
        title: t("roadmap.title"),
        message: t("roadmap.auditBlockedByRunning"),
      })
      return
    }
    setAuditBusy(true)
    try {
      const result = await sdk.client.session.command({
        sessionID: props.session_id,
        command: "roadmap-audit",
        arguments: "",
      })
      if (result.error) {
        toast.show({
          variant: "error",
          title: t("roadmap.title"),
          message: t("roadmap.auditFailed") + ": " + (result.error.data?.message ?? ""),
        })
        return
      }
      const part = result.data?.parts.find(
        (item): item is Extract<typeof item, { type: "tool" }> =>
          item.type === "tool" && (item as { tool?: string }).tool === "roadmap_audit",
      ) as { state?: { status?: string; error?: string; metadata?: { ok?: boolean } } } | undefined
      const failed = part?.state?.status === "error" || part?.state?.metadata?.ok === false
      toast.show({
        variant: failed ? "error" : "success",
        title: t("roadmap.title"),
        message: failed ? (part?.state?.error ?? t("roadmap.auditFailed")) : t("roadmap.auditPassed"),
      })
    } catch (error) {
      toast.show({
        variant: "error",
        title: t("roadmap.title"),
        message: error instanceof Error ? error.message : t("roadmap.auditFailed"),
      })
    } finally {
      setAuditBusy(false)
      live.refresh()
    }
  }

  // Keyboard-first: the audit is an action on this tab, so it must not require
  // a mouse. `alt+a` (meta) is used deliberately: a bare `a` would fire while
  // the user types in the prompt even though this tab is merely visible.
  useKeyboard((event) => {
    if (props.visible?.() === false) return
    if (event.name !== "a" || !event.meta || review().length === 0 || auditBusy()) return
    event.preventDefault?.()
    void startAudit()
  })

  // One spinner clock for all running rows, and only while at least one worker
  // is active: an idle roadmap must not repaint the sidebar forever. The
  // boolean memo keeps the timer from restarting on every roadmap poll, which
  // would reset the animation phase twice a second.
  const [spin, setSpin] = createSignal(0)
  const hasRunning = createMemo(() => running().length > 0)
  createEffect(() => {
    if (!hasRunning()) return
    const timer = setInterval(() => setSpin((value) => value + 1), SPINNER_MS)
    onCleanup(() => clearInterval(timer))
  })

  function confirmDone(item: RoadmapChecklistItem) {
    dialog.replace(() => (
      <DialogConfirm
        title={t("roadmap.sendReviewTitle")}
        message={t("roadmap.sendReviewMessage", { id: item.id })}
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
          // A write that would be `done` without a passing audit is downgraded
          // to `in_review`; say so instead of claiming completion.
          message: marked.deferred
            ? t("roadmap.sentReview", { id: itemID })
            : t("roadmap.markedDone", { id: itemID }),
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
      live.refresh()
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

          {/* The accounting invariant is checked in the pure model. If it ever
              breaks, say so loudly — do not print counts that silently fail
              to add up to the total. */}
          <Show when={!checklist()!.balanced}>
            <text fg={theme.error} wrapMode="word" paddingTop={1}>
              {icons.warning}{" "}
              {t("roadmap.mismatch", { accounted: accounted(), total: checklist()!.total })}
            </text>
          </Show>

          <scrollbox flexGrow={1} minHeight={0} paddingRight={1}>
            <box flexDirection="column">
              {/* Running first: parallel workers are the state the user must
                  see without scrolling. Every row here has its own worktree
                  (or is the goal's current stage), so the list is not capped
                  at one — the old single-stage highlight hid the other three. */}
              <Show when={running().length > 0}>
                <SectionHeader
                  title={t("roadmap.inProgress")}
                  count={running().length}
                  collapsed={!runningOpen()}
                  onToggle={() => setRunningOpen((value) => !value)}
                  paddingTop={1}
                />
                <Show when={runningOpen()}>
                  <For each={running()}>
                    {(item) => (
                      <RoadmapRow
                        item={item}
                        action="done"
                        budget={budget}
                        theme={theme}
                        spin={spin()}
                        busy={busy() === item.id}
                        hover={hover() === item.id}
                        onHover={setHover}
                        onAction={() => confirmDone(item)}
                      />
                    )}
                  </For>
                </Show>
              </Show>

              {/* In review is its own state: implementation is merged, the
                  whole-roadmap audit has not accepted it yet. No done action —
                  only the audit may promote these rows to Completed. */}
              <Show when={review().length > 0}>
                <SectionHeader
                  title={t("roadmap.inReview")}
                  count={review().length}
                  collapsed={!reviewOpen()}
                  onToggle={() => setReviewOpen((value) => !value)}
                  paddingTop={1}
                  action={
                    <text
                      fg={auditBusy() ? theme.warning : theme.accent}
                      onMouseDown={(event: any) => {
                        event?.preventDefault?.()
                        void startAudit()
                      }}
                    >
                      {auditBusy() ? t("roadmap.auditRunning") : `[${t("roadmap.auditRun")}]`}
                    </text>
                  }
                />
                <Show when={reviewOpen()}>
                  <Show
                    when={running().length > 0}
                    fallback={
                      <Show
                        when={auditFailure()}
                        fallback={<text fg={theme.textMuted} wrapMode="word">{t("roadmap.auditWaiting")}</text>}
                      >
                        <text fg={theme.error} wrapMode="word">
                          {t("roadmap.auditLastFailed", { reason: auditFailure()! })}
                        </text>
                      </Show>
                    }
                  >
                    <text fg={theme.textMuted} wrapMode="word">{t("roadmap.auditBlockedByRunning")}</text>
                  </Show>
                  {/* Mouse-first: the shortcut label is itself a click target,
                      so `alt+a` never becomes the only way to start the audit. */}
                  <text
                    fg={theme.textMuted}
                    wrapMode="none"
                    onMouseDown={(event: any) => {
                      event?.preventDefault?.()
                      void startAudit()
                    }}
                  >
                    {t("roadmap.auditHintKey")}
                  </text>
                  <For each={review()}>
                    {(item) => (
                      <RoadmapRow
                        item={item}
                        budget={budget}
                        theme={theme}
                        spin={spin()}
                        hover={hover() === item.id}
                        onHover={setHover}
                      />
                    )}
                  </For>
                </Show>
              </Show>

              <Show when={queued().length > 0}>
                <SectionHeader
                  title={t("roadmap.queued")}
                  count={queued().length}
                  collapsed={!queuedOpen()}
                  onToggle={() => setQueuedOpen((value) => !value)}
                  paddingTop={1}
                />
                <Show when={queuedOpen()}>
                  <For each={queued()}>
                    {(item) => (
                      <RoadmapRow
                        item={item}
                        action="done"
                        budget={budget}
                        theme={theme}
                        spin={spin()}
                        busy={busy() === item.id}
                        hover={hover() === item.id}
                        onHover={setHover}
                        onAction={() => confirmDone(item)}
                      />
                    )}
                  </For>
                </Show>
              </Show>

              <Show when={items().length === 0}>
                <box paddingTop={1}>
                  <text fg={theme.textMuted} wrapMode="word">
                    {t("roadmap.noActive")}
                  </text>
                </box>
              </Show>

              {/* Blocked is pending work parked behind a blocker: it will not
                  be picked up next, so it has its own counted section instead
                  of sitting in Queued. It starts open so nothing disappears. */}
              <Show when={blocked().length > 0}>
                <SectionHeader
                  title={t("roadmap.blocked")}
                  count={blocked().length}
                  collapsed={!blockedOpen()}
                  onToggle={() => setBlockedOpen((value) => !value)}
                  paddingTop={1}
                />
                <Show when={blockedOpen()}>
                  <For each={blocked()}>
                    {(item) => (
                      <RoadmapRow
                        item={item}
                        budget={budget}
                        theme={theme}
                        spin={spin()}
                        hover={hover() === item.id}
                        onHover={setHover}
                      />
                    )}
                  </For>
                </Show>
              </Show>

              {/* A source entry with no usable id (or a duplicate) cannot join
                  the plan, but it is still an item in the file: it gets its
                  own warning section instead of disappearing. */}
              <Show when={invalid().length > 0}>
                <box paddingTop={1}>
                  <text fg={theme.error} attributes={TextAttributes.BOLD}>
                    {icons.warning} {t("roadmap.unknown")} · {invalid().length}
                  </text>
                </box>
                <For each={invalid()}>
                  {(item) => (
                    <RoadmapRow
                      item={item}
                      budget={budget}
                      theme={theme}
                      spin={spin()}
                      hover={hover() === item.id}
                      onHover={setHover}
                    />
                  )}
                </For>
                <text fg={theme.error} wrapMode="word">
                  {t("roadmap.unknownHint")}
                </text>
              </Show>

              <Show when={checklist()!.doneTotal > 0}>
                <SectionHeader
                  title={t("roadmap.completed")}
                  count={checklist()!.doneTotal}
                  collapsed={!doneOpen()}
                  onToggle={() => setDoneOpen((value) => !value)}
                  paddingTop={1}
                />
                <Show when={doneOpen()}>
                  <For each={done()}>
                    {(item) => (
                      <RoadmapRow
                        item={item}
                        action="hide"
                        budget={budget}
                        theme={theme}
                        spin={spin()}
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
                {icons.refresh} {t("roadmap.showHidden", { count: hidden().length })}
              </text>
            </Show>
            <Show when={(checklist()!.excluded ?? 0) > 0}>
              <text fg={theme.textMuted} wrapMode="word">
                {t("roadmap.excluded", { count: checklist()!.excluded })}
              </text>
            </Show>
            {/* Every interactive glyph gets a hint — nothing in this tab is a
                mystery symbol the user has to guess at. The mark-done action is
                an arrow, never a check: a check on a pending row read as "done". */}
            <text fg={theme.textMuted} wrapMode="word">
              [{icons.arrowRight}] {t("roadmap.doneAction")}  [{icons.xmark}] {t("roadmap.hideAction")}
            </text>
            <text fg={theme.textMuted} wrapMode="word">
              [{icons.foldClosed}/{icons.foldOpen}] {t("roadmap.foldAction")}  [{icons.refresh}] {t("roadmap.showHiddenAction")}
            </text>
            <text fg={theme.textMuted} wrapMode="word">
              {icons.pending} {t("roadmap.inReview")}  {icons.disconnected} {t("roadmap.queued")}  !{" "}
              {t("roadmap.blocked")}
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
