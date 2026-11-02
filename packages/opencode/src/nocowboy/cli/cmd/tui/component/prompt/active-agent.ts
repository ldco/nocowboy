import type { Message, SessionStatus } from "@nocowboy/sdk/v2"

/**
 * The agent that is actually running the session's current turn.
 *
 * A `#route:` directive does not switch the user's manual selection — the
 * server runs the routed hop under another agent and records that agent on the
 * assistant message it creates (`msg.agent`). The TUI receives those records
 * through live `message.updated` sync events, so the newest message is the only
 * source of truth for "who is running right now".
 *
 * While the session is idle there is no running agent: return `undefined` so
 * the caller falls back to the user's manual choice (the value Tab changes).
 * This is what makes the indicator return to `auto` after a routed turn instead
 * of sticking to the last agent that wrote a message.
 */
export function activeAgent(input: {
  status: SessionStatus | undefined
  messages: readonly Message[]
}): string | undefined {
  if (!input.status || input.status.type === "idle") return undefined
  return input.messages.at(-1)?.agent
}
