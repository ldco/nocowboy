/**
 * Mode badge glyphs (icons, not words — the prompt bar has no room for labels).
 *
 * The badge answers only "which mode is this session in and is it armed":
 *  - bolt               — no goal
 *  - bolt + ▶ / ⏸        — a custom autopilot goal, armed / paused
 *  - flag + ▶ / ⏸        — a roadmap run, armed / paused
 *
 * Colour carries the same state (accent when armed, muted when paused), so the
 * click target stays one or two cells wide. The *step* and *progress* live in
 * the sidebar's "Roadmap" section (`sidebar-roadmap.tsx`). Kept free of TUI
 * runtime imports (icons are plain constants) so it can be unit-tested alone.
 */
import { icons } from "@/nocowboy/icons"

export function runLabel(
  goal:
    | {
        auto: boolean
        roadmap?: boolean
      }
    | undefined,
): string {
  if (!goal) return icons.bolt
  const icon = goal.roadmap === true ? icons.flag : icons.bolt
  return `${icon}${goal.auto ? "▶" : "⏸"}`
}
