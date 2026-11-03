/**
 * Pure model for the prompt action bar.
 *
 * The TUI has two ways to reach a prompt action: the mouse (hover/click) and
 * the keyboard action-focus mode. Both need the same ordered list of actions
 * and the same "what does this icon do" description, so the list lives here and
 * not inside the JSX of a particular button.
 *
 * No Solid imports: the registry is unit-testable without a renderer.
 */

export type ActionDescriptor = {
  /** One-line description shown in the persistent hint bar. */
  hint: string
  /** Optional keyboard shortcut, already formatted for display. */
  shortcut?: string
  /** Icon glyph rendered next to the hint. */
  icon?: string
  /** A disabled action stays visible but cannot be run. */
  enabled?: boolean
  run: () => void
}

type Entry = {
  id: number
  get: () => ActionDescriptor
}

export type ActionRegistry = {
  register(get: () => ActionDescriptor): number
  unregister(id: number): void
  ids(): number[]
  get(id: number): ActionDescriptor | undefined
  list(): { id: number; action: ActionDescriptor }[]
}

export function createActionRegistry(): ActionRegistry {
  let nextID = 1
  const entries: Entry[] = []

  return {
    register(get) {
      const id = nextID++
      entries.push({ id, get })
      return id
    },
    unregister(id) {
      const index = entries.findIndex((entry) => entry.id === id)
      if (index >= 0) entries.splice(index, 1)
    },
    ids() {
      return entries.map((entry) => entry.id)
    },
    get(id) {
      return entries.find((entry) => entry.id === id)?.get()
    },
    list() {
      return entries.map((entry) => ({ id: entry.id, action: entry.get() }))
    },
  }
}

/**
 * Next action index in `direction` (+1 / -1), skipping disabled actions and
 * wrapping. Returns -1 when every action is disabled.
 */
export function nextEnabledIndex(
  actions: readonly { enabled?: boolean }[],
  current: number,
  direction: 1 | -1,
): number {
  if (actions.length === 0) return -1
  let index = current
  for (let step = 0; step < actions.length; step++) {
    index = (index + direction + actions.length) % actions.length
    if (actions[index]?.enabled !== false) return index
  }
  return -1
}

/** First enabled index, or -1. */
export function firstEnabledIndex(actions: readonly { enabled?: boolean }[]): number {
  return actions.findIndex((action) => action.enabled !== false)
}

/** The single line rendered for an action. */
export function describeAction(action: Pick<ActionDescriptor, "hint" | "shortcut">): string {
  return action.shortcut ? `${action.hint} (${action.shortcut})` : action.hint
}
