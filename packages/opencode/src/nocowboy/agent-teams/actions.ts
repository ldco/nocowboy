/**
 * Operator actions for a stalled agent: nudge and handoff.
 *
 * Both reuse primitives that already exist in this codebase — the agent-team
 * mailbox for a nudge and the NUTAUSIK handoff record for a handoff. There is
 * no new transport and no second queue: the ports below are the existing
 * functions, injected only so tests can observe the delegation.
 */
import { AgentMailbox, type TeamMessage, type TeamMessageType } from "./mailbox"
import { callTool, type MemoryContext } from "../nutausik-client"
import type { MemoryResult } from "../memory-adapter"

export type NudgeInput = {
  teamID: string
  /** Who sends the nudge. Defaults to the operator. */
  from?: string
  to: string
  content: string
  type?: TeamMessageType
}

export type HandoffInput = {
  /** Project directory the handoff record belongs to. */
  directory: string
  /** Session whose context is being handed off. */
  sessionID: string
  summary: string
  taskSlug?: string
  state?: Record<string, unknown>
}

export type NudgePort = (input: {
  teamID: string
  from: string
  to: string
  type?: TeamMessageType
  content: string
}) => Promise<TeamMessage>

export type HandoffPort = (
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: MemoryContext,
) => Promise<MemoryResult>

/** Send a hint to an agent through its existing team mailbox. */
export async function nudgeAgent(
  input: NudgeInput,
  ports: { send?: NudgePort } = {},
): Promise<TeamMessage> {
  const content = input.content.trim()
  if (!content) throw new Error("a nudge needs a non-empty message")
  return (ports.send ?? AgentMailbox.send)({
    teamID: input.teamID,
    from: input.from ?? "operator",
    to: input.to,
    type: input.type ?? "text",
    content,
  })
}

/**
 * Persist a handoff record for the selected agent. The next step can load it
 * with the existing `nutausik_handoff_load`; nothing about the context travels
 * through a new channel.
 */
export async function handoffAgent(
  input: HandoffInput,
  ports: { save?: HandoffPort } = {},
): Promise<MemoryResult> {
  if (!input.summary.trim()) throw new Error("a handoff needs a non-empty summary")
  const args: Record<string, unknown> = {
    session_id: input.sessionID,
    summary: input.summary,
  }
  if (input.taskSlug !== undefined) args.task_slug = input.taskSlug
  if (input.state !== undefined) args.state = input.state
  return (ports.save ?? callTool)("nutausik_handoff_save", args, {
    projectDir: input.directory,
    sessionID: input.sessionID,
  })
}
