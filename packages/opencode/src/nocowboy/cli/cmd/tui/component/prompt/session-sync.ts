/**
 * Effects that follow the session, not the keystrokes: the placeholder picks a
 * fresh example per session, and a resumed turn restores the agent and model it
 * ran with unless the command line pinned them.
 */

import { createEffect, on } from "solid-js"
import { KiloSessionTuiSync } from "@/nocowboy/session/tui-sync"
import { randomIndex } from "./format"
import type { UserMessage } from "@nocowboy/sdk/v2"
import type { PromptProps } from "./props"

type Sync = ReturnType<typeof import("@tui/context/sync").useSync>
type Local = ReturnType<typeof import("@tui/context/local").useLocal>
type Args = ReturnType<typeof import("@tui/context/args").useArgs>
type Store = { placeholder: number }

export function createPromptSessionSync(ctx: {
  props: PromptProps
  sync: Sync
  local: Local
  args: Args
  list: () => string[]
  setStore: (key: "placeholder", value: number) => void
  lastUserMessage: () => UserMessage | undefined
}) {
  const { props, sync, local, args, list, setStore, lastUserMessage } = ctx
  let syncedKey: string | undefined

  createEffect(
    on(
      () => props.sessionID,
      () => {
        setStore("placeholder", randomIndex(list().length))
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    const sessionID = props.sessionID
    const msg = lastUserMessage()
    if (!sessionID || !msg) return
    const parts = sync.data.part[msg.id]
    if (!parts) return
    if (!KiloSessionTuiSync.model({ role: msg.role, parts })) return

    const key = [sessionID, msg.id].join(":")
    if (key === syncedKey) return
    syncedKey = key

    // Only set agent if it's a primary agent (not a subagent)
    const primary = local.agent.list().find((x) => x.name === msg.agent)
    if (msg.agent && primary) {
      // Keep command line --agent if specified.
      if (!args.agent) local.agent.set(msg.agent)
      if (msg.model && !primary.model && !args.agent) {
        local.model.set(msg.model)
        local.model.variant.set(msg.model.variant)
      }
    }
  })
}
