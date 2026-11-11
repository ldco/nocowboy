/**
 * Escalation list dialog (ADR-015 §5).
 *
 * The sidebar badge is not decoration: this is the action behind it. A human
 * can see every open escalation, acknowledge one (the P0 prompt path) or close
 * it with evidence — the same two ways an escalation's life ends in NUTAUSIK.
 *
 * Resolve requires a non-empty proof: the service rejects a bare "looks fine",
 * and this dialog mirrors that rule before the call so the human sees why.
 */
import { createSignal, For, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useDialog } from "@tui/ui/dialog"
import { useTheme } from "@tui/context/theme"
import { useProject } from "@tui/context/project"
import { callTool } from "@/nocowboy/nutausik-client"
import { DialogPrompt } from "@tui/ui/dialog-prompt"
import type { EscalationView } from "./escalation-badge"

function severityColor(theme: ReturnType<typeof useTheme>["theme"], severity: EscalationView["severity"]) {
  return severity === "P0" ? theme.error : severity === "P1" ? theme.warning : theme.textMuted
}

export function DialogEscalations(props: {
  escalations: readonly EscalationView[]
  /** Called after a record changed, so the sidebar badge reloads. */
  onChanged?: () => void
}) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const project = useProject()
  const [selected, setSelected] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()

  const current = () => props.escalations[selected()]

  const context = () => ({ projectDir: project.instance.directory() ?? "" })

  const ack = async () => {
    const item = current()
    if (!item) return
    setBusy(true)
    const result = await callTool("nutausik_escalation_ack", { id: item.id }, context())
    setBusy(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    props.onChanged?.()
    dialog.clear()
  }

  const askEvidence = () => {
    const item = current()
    if (!item) return
    dialog.replace(
      <DialogPrompt
        title={`Resolve ${item.severity} — proof required`}
        description={() => (
          <text fg={theme.textMuted} wrapMode="word">
            Reproduce the cause first. If it is gone or fixed, paste the evidence (command output, commit SHA,
            re-check result). A bare acknowledgement is not a resolution.
          </text>
        )}
        placeholder="e.g. systemctl is-active → inactive; oom_score_adj=0"
        onConfirm={(value) => void resolve(item, value)}
        onCancel={() => dialog.clear()}
      />,
    )
  }

  const resolve = async (item: EscalationView, raw: string) => {
    const resolution = raw.trim()
    if (!resolution) {
      setError("Evidence is required: paste the proof that the cause is gone.")
      return
    }
    setBusy(true)
    const result = await callTool("nutausik_escalation_resolve", { id: item.id, resolution }, context())
    setBusy(false)
    if (!result.ok) {
      setError(`Resolve failed: ${result.error.message}`)
      return
    }
    props.onChanged?.()
    dialog.clear()
  }

  useKeyboard((event) => {
    if (busy()) return
    const list = props.escalations
    if (event.name === "up") {
      event.preventDefault?.()
      setSelected((index) => (list.length === 0 ? 0 : (index - 1 + list.length) % list.length))
      return
    }
    if (event.name === "down") {
      event.preventDefault?.()
      setSelected((index) => (list.length === 0 ? 0 : (index + 1) % list.length))
      return
    }
    if (event.name === "return") {
      event.preventDefault?.()
      askEvidence()
      return
    }
    if (event.name === "a") {
      event.preventDefault?.()
      void ack()
    }
  })

  return (
    <box flexDirection="column" gap={1} paddingLeft={2} paddingRight={2}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          Open escalations — {props.escalations.length}
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <Show when={props.escalations.length > 0} fallback={<text fg={theme.textMuted}>Nothing is open.</text>}>
        <For each={props.escalations}>
          {(item, index) => (
            <box flexDirection="column" gap={0}>
              <text
                fg={index() === selected() ? theme.text : theme.textMuted}
                attributes={index() === selected() ? TextAttributes.BOLD : 0}
                onMouseDown={() => setSelected(index())}
                wrapMode="word"
              >
                {index() === selected() ? "› " : "  "}
                <span style={{ fg: severityColor(theme, item.severity) }}>{item.severity}</span> {item.reason}
              </text>
            </box>
          )}
        </For>
      </Show>
      <Show when={error()}>
        {(message) => (
          <text fg={theme.error} wrapMode="word">
            {message()}
          </text>
        )}
      </Show>
      <box flexDirection="row" gap={2}>
        <text fg={theme.textMuted}>enter resolve (evidence)</text>
        <text fg={theme.textMuted}>a acknowledge</text>
        <text fg={theme.textMuted}>esc close</text>
      </box>
    </box>
  )
}
