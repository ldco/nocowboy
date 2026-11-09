import { TextAttributes } from "@opentui/core"
import { createMemo, createSignal, For, Show } from "solid-js"
import { useDialog } from "@tui/ui/dialog"
import { DialogPrompt } from "@tui/ui/dialog-prompt"
import { useProject } from "@tui/context/project"
import { useTheme } from "@tui/context/theme"
import { useBindings } from "@tui/keymap"
import { renderTriageDetail, TriageSession, type TriageAction } from "@/nocowboy/audit/triage"

export interface DialogAuditTriageProps {
  /** Result of the previous action, shown above the key hints. */
  notice?: string
}

/**
 * Audit triage dialog: one queue over the newest audit findings.
 *
 * The dialog is a thin renderer: every decision goes through TriageSession,
 * which owns dedupe, suppression expiry and the ticket write. Keys:
 * a accept, x reject, s suppress, t create ticket, u clear, esc close.
 */
export function DialogAuditTriage(props: DialogAuditTriageProps) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const project = useProject()
  const root = project.instance.path().directory

  const [revision, setRevision] = createSignal(0)
  const [selected, setSelected] = createSignal(0)
  const [notice, setNotice] = createSignal(props.notice)

  const session = createMemo(() => {
    revision()
    return TriageSession.open({ root })
  })
  const rows = createMemo(() => session().rows())
  const index = createMemo(() => {
    const total = rows().length
    if (total === 0) return 0
    return Math.min(selected(), total - 1)
  })
  const active = createMemo(() => rows()[index()])
  const entry = createMemo(() => {
    const row = active()
    return row ? session().entry(row.id) : undefined
  })

  function reopen(message?: string): void {
    dialog.replace(() => <DialogAuditTriage {...(message ? { notice: message } : {})} />)
  }

  function move(delta: number): void {
    const total = rows().length
    if (total === 0) return
    setSelected((value) => (value + delta + total) % total)
  }

  function run(action: TriageAction): void {
    const row = active()
    if (!row) return
    const outcome = session().act(row.id, action)
    setNotice(outcome.message)
    setRevision((value) => value + 1)
  }

  async function reject(): Promise<void> {
    if (!active()) return
    const reason = await DialogPrompt.show(dialog, "Rejection reason", { placeholder: "why this finding is not work" })
    if (reason === null) return reopen()
    run({ kind: "reject", reason })
  }

  async function suppress(): Promise<void> {
    if (!active()) return
    const owner = await DialogPrompt.show(dialog, "Suppression owner", { placeholder: "team or person" })
    if (owner === null) return reopen()
    const reason = await DialogPrompt.show(dialog, "Suppression reason", { placeholder: "why the finding waits" })
    if (reason === null) return reopen()
    const expires = await DialogPrompt.show(dialog, "Expiry YYYY-MM-DD (empty = never)", { placeholder: "2026-12-31" })
    if (expires === null) return reopen()
    run({ kind: "suppress", owner, reason, ...(expires.trim() !== "" ? { expires: expires.trim() } : {}) })
  }

  useBindings(() => ({
    bindings: [
      { key: "escape", desc: "Close triage", group: "Triage", cmd: () => dialog.clear() },
      { key: "up", desc: "Previous finding", group: "Triage", cmd: () => move(-1) },
      { key: "k", desc: "Previous finding", group: "Triage", cmd: () => move(-1) },
      { key: "down", desc: "Next finding", group: "Triage", cmd: () => move(1) },
      { key: "j", desc: "Next finding", group: "Triage", cmd: () => move(1) },
      { key: "a", desc: "Accept finding", group: "Triage", cmd: () => run({ kind: "accept" }) },
      { key: "x", desc: "Reject finding", group: "Triage", cmd: () => { void reject() } },
      { key: "s", desc: "Suppress finding", group: "Triage", cmd: () => { void suppress() } },
      { key: "t", desc: "Create backlog ticket", group: "Triage", cmd: () => run({ kind: "create-ticket" }) },
      { key: "u", desc: "Clear decision", group: "Triage", cmd: () => run({ kind: "clear" }) },
    ],
  }))

  return (
    <box paddingLeft={2} paddingRight={2} gap={1} paddingBottom={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          Audit triage
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <text fg={theme.textMuted}>
        {String(session().summary.total) + " finding(s): " + String(session().summary.open) + " open, " + String(session().summary.suppressed) + " suppressed, " + String(session().summary.rejected) + " rejected, " + String(session().summary.dropped) + " dropped"}
      </text>
      <Show when={session().warning}>
        {(warning) => <text fg={theme.warning}>{warning()}</text>}
      </Show>
      <Show when={rows().length > 0} fallback={<text fg={theme.textMuted}>No findings to triage. Run /audit first.</text>}>
        <scrollbox maxHeight={12}>
          <For each={rows()}>
            {(row, position) => (
              <box
                flexDirection="row"
                gap={1}
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={position() === index() ? theme.primary : undefined}
              >
                <text fg={position() === index() ? theme.selectedListItemText : theme.text}>
                  {"[" + row.severity + "]"}
                </text>
                <text fg={position() === index() ? theme.selectedListItemText : theme.textMuted}>{row.status}</text>
                <text fg={position() === index() ? theme.selectedListItemText : theme.text}>{row.title}</text>
              </box>
            )}
          </For>
        </scrollbox>
      </Show>
      <Show when={entry()}>
        {(value) => (
          <box>
            <For each={renderTriageDetail(value()).split("\n")}>
              {(line) => <text fg={theme.textMuted}>{line}</text>}
            </For>
          </box>
        )}
      </Show>
      <Show when={notice()}>
        {(message) => <text fg={theme.accent}>{message()}</text>}
      </Show>
      <text fg={theme.textMuted}>a accept   x reject   s suppress   t ticket   u clear   esc close</text>
    </box>
  )
}
