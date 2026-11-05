/**
 * lazysql's tview buttons only move focus on a mouse click; their callbacks are
 * bound to the printed shortcut (`N`ew, `C`onnect, `E`dit, `D`elete, `Q`uit,
 * F1 Save, F2 Test, Esc Cancel). The terminal forwards the click, then this
 * bridge sends the shortcut so the button actually activates.
 *
 * Buttons can share a row (the connection form has Save/Test/Connect/Cancel on
 * one line), so the label is chosen by the click column, not by line order.
 * The clicked row must also sit between the button's own box borders.
 */
export type ClickContext = {
  line: string
  above: string
  below: string
  /** Terminal column of the click, zero-based. */
  x: number
}

const BORDER = /[┌└╔╚]/

const BUTTONS: Array<{ label: string; key: string }> = [
  { label: "New", key: "n" },
  { label: "Connect", key: "c" },
  { label: "Edit", key: "e" },
  { label: "Delete", key: "d" },
  { label: "Quit", key: "q" },
  { label: "Save", key: "\x1bOP" }, // F1
  { label: "Test", key: "\x1bOQ" }, // F2
  { label: "Cancel", key: "\x1b" }, // Esc
]

export function lazysqlClickKey(ctx: ClickContext): string | undefined {
  if (!BORDER.test(ctx.above) || !BORDER.test(ctx.below)) return undefined

  const candidates = BUTTONS.flatMap((button) => {
    let at = ctx.line.indexOf(button.label)
    while (at >= 0) {
      const center = at + button.label.length / 2
      const distance = Math.abs(ctx.x - center)
      const found = { key: button.key, distance }
      at = ctx.line.indexOf(button.label, at + 1)
      if (distance <= button.label.length + 4) return [found]
    }
    return []
  })

  candidates.sort((a, b) => a.distance - b.distance)
  return candidates[0]?.key
}
