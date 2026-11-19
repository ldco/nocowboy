/**
 * View switches (sidebar, concealment, timestamps, thinking, details, scrollbar,
 * generic output) and the child session jumps.
 */

import { batch } from "solid-js"
import { nextThinkingMode } from "@tui/context/thinking"
import type { Accessor, Setter } from "solid-js"
import type { useDialog } from "@tui/ui/dialog"
import type { useThinkingMode, ThinkingMode } from "@tui/context/thinking"
import type { RouteContext, SessionRoute } from "@tui/context/route"
import type { Session } from "@nocowboy/sdk/v2"
import type { SessionCommand } from "./types"

export type ViewCommandsInput = {
  route: SessionRoute
  session: () => Session | undefined
  dialog: ReturnType<typeof useDialog>
  navigate: RouteContext["navigate"]
  sidebarVisible: Accessor<boolean>
  setSidebar: (next: Setter<"auto" | "hide">) => void
  setSidebarOpen: (next: boolean | ((prev: boolean) => boolean)) => void
  conceal: Accessor<boolean>
  setConceal: (next: boolean | ((prev: boolean) => boolean)) => void
  showTimestamps: Accessor<boolean>
  setTimestamps: (next: Setter<"hide" | "show">) => void
  thinking: ReturnType<typeof useThinkingMode>
  thinkingMode: Accessor<ThinkingMode>
  showDetails: Accessor<boolean>
  setShowDetails: (next: Setter<boolean>) => void
  setShowScrollbar: (next: Setter<boolean>) => void
  showGenericToolOutput: Accessor<boolean>
  setShowGenericToolOutput: (next: Setter<boolean>) => void
  moveFirstChild: () => void
  moveChild: (direction: number) => void
  childSessionHandler: (fn: () => void) => () => void
}

export function visibilityCommands(input: ViewCommandsInput): SessionCommand[] {
  return [
    {
      title: input.sidebarVisible() ? "Hide sidebar" : "Show sidebar",
      value: "session.sidebar.toggle",
      category: "Session",
      run: () => {
        batch(() => {
          const isVisible = input.sidebarVisible()
          input.setSidebar(() => (isVisible ? "hide" : "auto"))
          input.setSidebarOpen(!isVisible)
        })
        input.dialog.clear()
      },
    },

    {
      title: input.conceal() ? "Disable code concealment" : "Enable code concealment",
      value: "session.toggle.conceal",
      category: "Session",
      run: () => {
        input.setConceal((prev) => !prev)
        input.dialog.clear()
      },
    },

    {
      title: input.showTimestamps() ? "Hide timestamps" : "Show timestamps",
      value: "session.toggle.timestamps",
      category: "Session",
      slash: {
        name: "timestamps",
        aliases: ["toggle-timestamps"],
      },
      run: () => {
        input.setTimestamps((prev) => (prev === "show" ? "hide" : "show"))
        input.dialog.clear()
      },
    },

    {
      title: (() => {
        const next = nextThinkingMode(input.thinkingMode())
        if (next === "hide") return "Collapse thinking"
        return "Expand thinking"
      })(),
      value: "session.toggle.thinking",
      category: "Session",
      slash: {
        name: "thinking",
        aliases: ["toggle-thinking"],
      },
      run: () => {
        input.thinking.set(nextThinkingMode(input.thinkingMode()))
        input.dialog.clear()
      },
    },
  ]
}

export function detailCommands(input: ViewCommandsInput): SessionCommand[] {
  return [
    {
      title: input.showDetails() ? "Hide tool details" : "Show tool details",
      value: "session.toggle.actions",
      category: "Session",
      run: () => {
        input.setShowDetails((prev) => !prev)
        input.dialog.clear()
      },
    },

    {
      title: "Toggle session scrollbar",
      value: "session.toggle.scrollbar",
      category: "Session",
      run: () => {
        input.setShowScrollbar((prev) => !prev)
        input.dialog.clear()
      },
    },

    {
      title: input.showGenericToolOutput() ? "Hide generic tool output" : "Show generic tool output",
      value: "session.toggle.generic_tool_output",
      category: "Session",
      run: () => {
        input.setShowGenericToolOutput((prev) => !prev)
        input.dialog.clear()
      },
    },
  ]
}

export function childCommands(input: ViewCommandsInput): SessionCommand[] {
  return [
    {
      title: "Go to child session",
      value: "session.child.first",
      category: "Session",
      hidden: true,
      run: () => {
        input.moveFirstChild()
        input.dialog.clear()
      },
    },

    {
      title: "Go to parent session",
      value: "session.parent",
      category: "Session",
      hidden: true,
      enabled: !!input.session()?.parentID,
      run: input.childSessionHandler(() => {
        const parentID = input.session()?.parentID
        if (parentID) {
          input.navigate({
            type: "session",
            sessionID: parentID,
          })
        }
        input.dialog.clear()
      }),
    },

    {
      title: "Next child session",
      value: "session.child.next",
      category: "Session",
      hidden: true,
      enabled: !!input.session()?.parentID,
      run: input.childSessionHandler(() => {
        input.moveChild(1)
        input.dialog.clear()
      }),
    },

    {
      title: "Previous child session",
      value: "session.child.previous",
      category: "Session",
      hidden: true,
      enabled: !!input.session()?.parentID,
      run: input.childSessionHandler(() => {
        input.moveChild(-1)
        input.dialog.clear()
      }),
    },
  ]
}
