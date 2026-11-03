/** @jsxImportSource @opentui/solid */
/**
 * Persistent action hint bar + keyboard action-focus mode.
 *
 * A TUI has no GUI hover state that a user can rely on, so an icon-only button
 * is opaque unless the interface names it. This module keeps one line in the
 * prompt footer that:
 *
 * - always shows *something* useful (the action-focus shortcut and a hint that
 *   icons are discoverable), never an empty cell;
 * - updates as soon as the pointer enters an action and stays on screen after
 *   the pointer leaves (persistent, not transient);
 * - becomes a real keyboard navigator: F4 enters action focus, Tab/←/→ move,
 *   Enter runs the focused action, Esc returns to typing. The tooltip for the
 *   focused action appears immediately, which is the TUI equivalent of focus.
 *
 * Every action registers itself through `useActionItem`, so adding a button
 * cannot silently skip its tooltip: an unregistered action would simply not be
 * reachable by keyboard, and the unit test for the registry guards ordering.
 */

import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useTheme } from "@tui/context/theme"
import { useCommandShortcut, useBindings, reactiveMatcherFromSignal } from "@tui/keymap"
import { p } from "@tui/context/i18n"
import {
  createActionRegistry,
  describeAction,
  firstEnabledIndex,
  nextEnabledIndex,
  type ActionDescriptor,
} from "@/nocowboy/ui/action-registry"

const registry = createActionRegistry()
const [revision, setRevision] = createSignal(0)
const [hoveredID, setHoveredID] = createSignal<number>()
const [focusedID, setFocusedID] = createSignal<number>()

function actions() {
  // `revision` invalidates the list when a button mounts/unmounts; each
  // descriptor's own signals are read through `registry.list()` below.
  revision()
  return registry.list()
}

/** Register a button's action and expose hover/focus helpers. */
export function useActionItem(descriptor: () => ActionDescriptor) {
  // The registry owns the identity used by navigation. It is assigned on mount,
  // before any pointer or keyboard interaction can reach this button.
  let registeredID: number | undefined
  onMount(() => {
    registeredID = registry.register(descriptor)
    setRevision((value) => value + 1)
  })
  onCleanup(() => {
    if (registeredID !== undefined) registry.unregister(registeredID)
    setRevision((value) => value + 1)
  })
  // Re-publish when the descriptor's own signals change (YOLO on/off, run
  // control start/stop, a disabled reason changing), so the hint never lies.
  createEffect(() => {
    descriptor()
    setRevision((value) => value + 1)
  })
  return {
    hover() {
      if (registeredID !== undefined) setHoveredID(registeredID)
    },
    focused() {
      return registeredID !== undefined && focusedID() === registeredID
    },
  }
}

/** The action currently named by the hint bar (focus wins over hover). */
export function currentAction(): { id: number; action: ActionDescriptor; keyboard: boolean } | undefined {
  const focused = focusedID()
  if (focused !== undefined) {
    const action = registry.get(focused)
    if (action) return { id: focused, action, keyboard: true }
  }
  const hovered = hoveredID()
  if (hovered !== undefined) {
    const action = registry.get(hovered)
    if (action) return { id: hovered, action, keyboard: false }
  }
  return undefined
}

export function actionFocusActive() {
  return focusedID() !== undefined
}

function moveFocus(direction: 1 | -1) {
  const list = actions()
  const current = list.findIndex((entry) => entry.id === focusedID())
  const index = nextEnabledIndex(
    list.map((entry) => entry.action),
    current,
    direction,
  )
  if (index < 0) return
  setFocusedID(list[index]!.id)
}

export function enterActionFocus() {
  const list = actions()
  const index = firstEnabledIndex(list.map((entry) => entry.action))
  if (index < 0) return
  setFocusedID(list[index]!.id)
}

export function exitActionFocus() {
  setFocusedID(undefined)
}

export function toggleActionFocus() {
  if (actionFocusActive()) exitActionFocus()
  else enterActionFocus()
}

/** Run the focused action, if any. Returns whether something ran. */
export function runFocusedAction() {
  const current = currentAction()
  if (!current || !current.keyboard) return false
  if (current.action.enabled === false) return false
  exitActionFocus()
  current.action.run()
  return true
}

/**
 * The persistent hint line. Rendered in the prompt footer, where an empty cell
 * used to sit, so it costs no extra row and is visible while typing.
 */
export function ActionHintBar(props: { fallback?: JSX.Element }) {
  const { theme } = useTheme()
  const shortcut = useCommandShortcut("prompt.actions")
  const focused = createMemo(() => {
    revision()
    return currentAction()
  })

  // Keymap bindings, not a raw key listener: while the textarea or the agent
  // cycle owns Tab/arrows, a plain `useKeyboard` handler never sees them. The
  // layer is enabled only in action-focus mode and wins over the input layer.
  useBindings(() => ({
    priority: 100,
    enabled: reactiveMatcherFromSignal(actionFocusActive),
    bindings: [
      {
        key: "left,tab",
        desc: p("Previous action"),
        group: "Prompt actions",
        cmd: () => moveFocus(-1),
      },
      {
        key: "right,shift+tab",
        desc: p("Next action"),
        group: "Prompt actions",
        cmd: () => moveFocus(1),
      },
      {
        key: "return",
        desc: p("Run the focused action"),
        group: "Prompt actions",
        cmd: () => runFocusedAction(),
      },
      {
        key: "escape",
        desc: p("Close the action bar"),
        group: "Prompt actions",
        cmd: () => exitActionFocus(),
      },
    ],
  }))

  return (
    <Show
      when={props.fallback}
      fallback={
        <text fg={focused()?.keyboard ? theme.text : theme.textMuted} wrapMode="none" truncate>
          <Show when={focused()} fallback={<>{shortcut()} {p("actions — hover an icon for its purpose")}</>}>
            <Show when={focused()!.action.icon}>
              <span style={{ fg: theme.accent }}>{focused()!.action.icon} </span>
            </Show>
            {describeAction(focused()!.action)}
            <Show when={focused()!.keyboard}>
              <span style={{ fg: theme.textMuted }}>{"  "}{p("Tab/←/→ select · Enter run · Esc close")}</span>
            </Show>
          </Show>
        </text>
      }
    >
      {props.fallback}
    </Show>
  )
}

/** Reset module-level focus/hover between headless mounts (tests only). */
export function resetActionHintState() {
  setHoveredID(undefined)
  setFocusedID(undefined)
}
