/**
 * Token usage and the newest user message of the session.
 *
 * `usage` feeds the token row; `lastUserMessage` is the anchor the session-sync
 * effect reads to restore the agent and model a resumed turn ran with.
 */

import { createMemo } from "solid-js"
import type { AssistantMessage, UserMessage } from "@nocowboy/sdk/v2"
import type { PromptProps } from "./props"

type Sync = ReturnType<typeof import("@tui/context/sync").useSync>

export function createPromptUsage(ctx: { props: PromptProps; sync: Sync }) {
  const { props, sync } = ctx
  const lastUserMessage = createMemo(() => {
    if (!props.sessionID) return undefined
    const messages = sync.data.message[props.sessionID]
    if (!messages) return undefined
    return messages.findLast((m): m is UserMessage => m.role === "user")
  })

  const usage = createMemo(() => {
    if (!props.sessionID) return
    const msg = sync.data.message[props.sessionID] ?? []
    const last = msg.findLast((item): item is AssistantMessage => item.role === "assistant" && item.tokens.output > 0)
    if (!last) return

    const tokens =
      last.tokens.input + last.tokens.output + last.tokens.reasoning + last.tokens.cache.read + last.tokens.cache.write
    if (tokens <= 0) return

    const model = sync.data.provider.find((item) => item.id === last.providerID)?.models[last.modelID]
    const pct = model?.limit.context ? `${Math.round((tokens / model.limit.context) * 100)}%` : undefined
    const tokenStr =
      tokens >= 1000000
        ? `${(tokens / 1000000).toFixed(2)}M`
        : tokens >= 1000
          ? `${(tokens / 1000).toFixed(1)}K`
          : `${tokens}`
    return { context: pct ? `${tokenStr} (${pct})` : tokenStr }
  })

  return { lastUserMessage, usage }
}
