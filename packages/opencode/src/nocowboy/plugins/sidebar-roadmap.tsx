import type { TuiPlugin, TuiPluginModule, TuiThemeCurrent } from "@nocowboy/plugin/tui"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import path from "node:path"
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
import { useScreenOptional } from "@/nocowboy/components/nocowboy-bars"
import { useWorkbenchOptional } from "@/nocowboy/components/workbench"
import { defaultTicketPath, readTicket, toOrigin } from "./roadmap-ticket"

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
  focus?: boolean
  onAction?: () => void
  onHover: (id?: string) => void
  onFocus?: (id: string) => void
  onOpen?: () => void
}) {
  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      gap={1}
      backgroundColor={props.hover || props.focus ? props.theme.backgroundElement : undefined}
      onMouseOver={() => {
        props.onHover(props.item.id)
        props.onFocus?.(props.item.id)
      }}
      onMouseOut={() => props.onHover(undefined)}
      onMouseUp={(event: { button?: number; preventDefault?: () => void }) => {
        if (event?.button !== undefined && event.button !== 0) return
        event?.preventDefault?.()
        props.onOpen?.()
      }}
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
                  event?.stopPropagation?.()
                  props.onAction?.()
                }}
                onMouseUp={(event: any) => {
                  // The row opens the ticket on mouse-up; an action click must
                  // not also open it.
                  event?.preventDefault?.()
                  event?.stopPropagation?.()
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
  // Present in the app shell; absent when this widget is mounted standalone in
  // a render test. Navigation and the editor store live in the shell.
  const screen = useScreenOptional()
  const workbench = useWorkbenchOptional()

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
  const [focus, setFocus] = createSignal<string | undefined>()
  const [auditBusy, setAuditBusy] = createSignal(false)
  // Autopilot is the mode where finishing a roadmap stage must not ask the
  // human to press a shortcut. The audit is triggered by the harness; a manual
  // hint is noise while automation is healthy and an error is shown when it is
  // not. `autoError` is that error, rendered in red in the review section.
  const [autoError, setAutoError] = createSignal<string | undefined>()
  // Bumped after a failed automatic start so the effect can retry without
  // spinning: a network error must not become a busy loop.
  const [autoRetry, setAutoRetry] = createSignal(0)

  const goal = createMemo(() => sync.data.goal[props.session_id])
  const autopilot = createMemo(() => Boolean(goal()?.roadmap))
  const sessionStatus = createMemo(() => sync.data.session_status?.[props.session_id]?.type ?? "idle")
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
  // Visual order = keyboard navigation order for the roadmap list. Collapsed
  // sections are not on screen, so their rows are not adjacent to a visible one.
  const ordered = createMemo(() => [
    ...running(),
    ...review(),
    ...queued(),
    ...blocked(),
    ...(doneOpen() ? done() : []),
  ])
  const focused = createMemo(() => ordered().find((item) => item.id === focus()))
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

  // The reason an item is still waiting: the last failing audit's tail. It
  // comes from the durable review trail in docs/roadmap.json, not from a local
  // toast, so a restarted TUI still explains the wait. A FAIL returns reviewed
  // items to in_progress, so scanning only `review()` would lose the reason the
  // moment it appears — scan every non-done state.
  const auditFailure = createMemo(() => {
    const trails = [...review(), ...running(), ...queued(), ...blocked()]
      .map((item) => item.review)
      .filter((trail): trail is NonNullable<typeof trail> => !!trail && trail.audit?.ok === false)
      .sort((a, b) => String(b.audit?.at ?? b.failed_at ?? "").localeCompare(String(a.audit?.at ?? a.failed_at ?? "")))
    const reason = trails[0]?.audit?.error?.trim().split("\n").filter(Boolean).at(-1)
    return reason
  })

  async function startAudit(options: { auto?: boolean } = {}): Promise<boolean> {
    if (auditBusy()) return false
    // The audit runs in the trunk and would skip the verify directives of an
    // in-progress item, which is exactly how a false PASS is produced. Refuse
    // and say why instead of letting the server reject it silently.
    if (running().length > 0) {
      if (!options.auto) {
        toast.show({
          variant: "error",
          title: t("roadmap.title"),
          message: t("roadmap.auditBlockedByRunning"),
        })
      }
      return false
    }
    setAuditBusy(true)
    setAutoError(undefined)
    try {
      const result = await sdk.client.session.command({
        sessionID: props.session_id,
        command: "roadmap-audit",
        arguments: "",
      })
      if (result.error) {
        const reason = result.error.data?.message ?? ""
        setAutoError(reason || t("roadmap.auditFailed"))
        toast.show({
          variant: "error",
          title: t("roadmap.title"),
          message: t("roadmap.auditFailed") + ": " + reason,
        })
        return false
      }
      const part = result.data?.parts.find(
        (item): item is Extract<typeof item, { type: "tool" }> =>
          item.type === "tool" && (item as { tool?: string }).tool === "roadmap_audit",
      ) as { state?: { status?: string; error?: string; metadata?: { ok?: boolean } } } | undefined
      const failed = part?.state?.status === "error" || part?.state?.metadata?.ok === false
      if (failed) {
        setAutoError(part?.state?.error ?? t("roadmap.auditFailed"))
      }
      toast.show({
        variant: failed ? "error" : "success",
        title: t("roadmap.title"),
        message: failed ? (part?.state?.error ?? t("roadmap.auditFailed")) : t("roadmap.auditPassed"),
      })
      return !failed
    } catch (error) {
      const reason = error instanceof Error ? error.message : t("roadmap.auditFailed")
      setAutoError(reason)
      toast.show({
        variant: "error",
        title: t("roadmap.title"),
        message: reason,
      })
      return false
    } finally {
      setAuditBusy(false)
      live.refresh()
    }
  }

  // Autopilot owns the audit transition. A stage that reaches `in_review` on an
  // idle session used to sit there forever: the automatic audit only ran at the
  // end of an agent turn, so the roadmap said "In review" while no turn — and no
  // Activity row — existed. Start the deterministic audit here, keyed by the
  // reviewed set so it runs once and retries only after a failure backoff.
  let autoKey = ""
  createEffect(() => {
    if (!autopilot()) return
    if (props.visible?.() === false) return
    void autoRetry()
    const ids = review()
      .map((item) => item.id)
      .join(",")
    if (!ids) {
      autoKey = ""
      return
    }
    // Never start a second audit, and never race an in-progress stage.
    if (auditBusy() || running().length > 0) return
    if (sessionStatus() !== "idle") return
    const key = `${ids}|${autoRetry()}`
    if (key === autoKey) return
    autoKey = key
    void startAudit({ auto: true }).then((ok) => {
      if (ok) return
      // A failed start is a real error state: show it and try again after the
      // backoff. Without the timer the effect would never re-run, and the user
      // would be back to pressing a manual shortcut.
      setTimeout(() => setAutoRetry((value) => value + 1), 15_000)
    })
  })

  // Keyboard-first: the audit is an action on this tab, so it must not require
  // a mouse. `alt+a` (meta) is used deliberately: a bare `a` would fire while
  // the user types in the prompt even though this tab is merely visible.
  useKeyboard((event) => {
    if (props.visible?.() === false) return
    if (event.name !== "a" || !event.meta || review().length === 0 || auditBusy()) return
    event.preventDefault?.()
    void startAudit()
  })

  // Keyboard is the secondary layer: it only owns the list while the pointer
  // is over it, so bare arrows and Enter never steal keys from the prompt.
  useKeyboard((event) => {
    if (props.visible?.() === false) return
    if (dialog.stack.length > 0) return
    if (!hover()) return
    if (event.name === "up" || event.name === "down") {
      event.preventDefault?.()
      moveFocus(event.name === "up" ? -1 : 1)
      return
    }
    if (event.name === "return") {
      event.preventDefault?.()
      const item = focused()
      if (item) openTicket(item)
    }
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

  function moveFocus(delta: number) {
    const list = ordered()
    if (list.length === 0) return
    const current = list.findIndex((item) => item.id === focus())
    const next = current < 0 ? 0 : (current + delta + list.length) % list.length
    const item = list[next]!
    setFocus(item.id)
    setHover(item.id)
  }

  /**
   * Open the ticket in the Editor screen, not a modal. The file is resolved
   * synchronously (source → canonical → backlog); a missing ticket still opens
   * its canonical path so the Editor can offer to create it. Standalone widgets
   * outside the app shell have no navigation target, so the click is a no-op.
   */
  async function openTicket(item: RoadmapChecklistItem) {
    setFocus(item.id)
    if (!screen || !workbench) return
    const base = root()
    if (!base) return
    // Switch first: the read is a tiny markdown file and the Editor shows its
    // loading state instead of leaving the user on the previous screen.
    screen.setScreen("edit")
    const ticket = await readTicket(base, item.id)
    const absolute = ticket.path ?? defaultTicketPath(base, item.id)
    const relative = path.relative(base, absolute)
    await workbench.openFile(relative, {
      mode: "view",
      origin: {
        ...toOrigin(base, item.id, ticket.status === "missing" ? undefined : ticket),
        missing: ticket.status === "missing",
      },
    })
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

          {/* A FAIL returns the reviewed items to in_progress, which removes the
              review section — and with it the only place the reason was shown.
              Keep the last audit error visible at the top so a failed audit is
              never a silent state change. */}
          <Show when={review().length === 0 && auditFailure()}>
            <text fg={theme.error} wrapMode="word" paddingTop={1}>
              {t("roadmap.auditLastFailed", { reason: auditFailure()! })}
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
                        onFocus={setFocus}
                        focus={focus() === item.id}
                        onOpen={() => openTicket(item)}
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
                        fallback={
                          <text fg={theme.textMuted} wrapMode="word">
                            {autopilot() ? t("roadmap.auditAutoWaiting") : t("roadmap.auditWaiting")}
                          </text>
                        }
                      >
                        <text fg={theme.error} wrapMode="word">
                          {t("roadmap.auditLastFailed", { reason: auditFailure()! })}
                        </text>
                      </Show>
                    }
                  >
                    <text fg={theme.textMuted} wrapMode="word">{t("roadmap.auditBlockedByRunning")}</text>
                  </Show>
                  {/* In autopilot the harness starts the audit; a manual shortcut
                      is noise and implies the user must babysit the run. The
                      mouse target stays for the manual (no-goal) mode, and an
                      automatic start failure is shown in red instead. */}
                  <Show when={!autopilot()}>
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
                  </Show>
                  <Show when={autopilot() && !auditBusy() && running().length === 0 && review().length > 0}>
                    <text fg={theme.textMuted} wrapMode="word">{t("roadmap.auditAuto")}</text>
                  </Show>
                  <Show when={autoError()}>
                    <text fg={theme.error} wrapMode="word">
                      {t("roadmap.auditAutoFailed", { reason: autoError()! })}
                    </text>
                  </Show>
                  <For each={review()}>
                    {(item) => (
                      <RoadmapRow
                        item={item}
                        budget={budget}
                        theme={theme}
                        spin={spin()}
                        hover={hover() === item.id}
                        onHover={setHover}
                        onFocus={setFocus}
                        focus={focus() === item.id}
                        onOpen={() => openTicket(item)}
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
                        onFocus={setFocus}
                        focus={focus() === item.id}
                        onOpen={() => openTicket(item)}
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
                        onFocus={setFocus}
                        focus={focus() === item.id}
                        onOpen={() => openTicket(item)}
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
                        onFocus={setFocus}
                        focus={focus() === item.id}
                        onOpen={() => openTicket(item)}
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
            <text fg={theme.textMuted} wrapMode="word">
              {icons.pointer} {t("roadmap.openAction")}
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
