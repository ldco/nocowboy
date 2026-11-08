/**
 * Sidebar badge for the workspace lease.
 *
 * While a roadmap run holds the trunk, a second instance is read-only. The
 * badge names the owner (session and run) so the human can find the window
 * that owns the run instead of guessing why edits are refused. The state is
 * read from the lock metadata on disk, not from the model's prompt: the badge
 * and the tool gate agree because they read the same lease.
 */
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { useProject } from "@tui/context/project"
import { useTheme } from "@tui/context/theme"
import { icons } from "@/nocowboy/icons"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"

/** Refresh cadence: cheap enough to keep the badge honest without polling git. */
const REFRESH_MS = 2_000

export function WorkspaceLeaseRow() {
  const project = useProject()
  const { theme } = useTheme()
  const [status, setStatus] = createSignal<WorkspaceLease.LeaseStatus>()

  const root = () => project.data.instance.path.directory
  onMount(() => {
    const tick = () => {
      try {
        setStatus(WorkspaceLease.peek(root()))
      } catch {
        setStatus(undefined)
      }
    }
    tick()
    const timer = setInterval(tick, REFRESH_MS)
    onCleanup(() => clearInterval(timer))
  })

  const ownerLine = (owner: WorkspaceLease.WorkspaceOwner | undefined) => {
    if (!owner) return "owner unknown"
    return `session ${owner.sessionID.slice(0, 12)}${owner.runId ? ` · run ${owner.runId}` : ""}`
  }

  const badge = createMemo(() => {
    const value = status()
    if (!value?.held) return undefined
    return {
      ours: value.ours,
      text: value.ours
        ? "workspace lease: this run owns the trunk"
        : `read-only · ${ownerLine(value.owner)}`,
    }
  })

  return (
    <Show when={badge()}>
      {(item) => (
        <text fg={item().ours ? theme.warning : theme.error} wrapMode="word">
          {icons.lock} {item().text}
        </text>
      )}
    </Show>
  )
}
