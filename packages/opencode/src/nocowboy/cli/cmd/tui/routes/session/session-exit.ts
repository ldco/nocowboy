/**
 * Inside a subagent session the parent owns the exit; a double ctrl+c still
 * leaves from the child, so the key is bound here with a one-second window.
 */

import { createSignal } from "solid-js"
import { BoxRenderable } from "@opentui/core"
import type { KeyEvent } from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { useBindings } from "@tui/keymap"
import type { useExit } from "@tui/context/exit"
import type { Session } from "@nocowboy/sdk/v2"

export type SessionExitInput = {
  session: () => Session | undefined
  exit: ReturnType<typeof useExit>
}

export function bindSessionExit(input: SessionExitInput) {
  const [exitPress, setExitPress] = createSignal(0)
  useBindings(() => ({
    enabled: Boolean(input.session()?.parentID),
    bindings: [
      {
        key: "ctrl+c",
        desc: "Exit application",
        group: "Session",
        cmd: ({ event }: CommandContext<BoxRenderable, KeyEvent>) => {
          event.preventDefault()
          event.stopPropagation()
          setExitPress(exitPress() + 1)
          setTimeout(() => setExitPress(0), 1000)
          if (exitPress() >= 2) void input.exit()
        },
      },
    ],
  }))
}
