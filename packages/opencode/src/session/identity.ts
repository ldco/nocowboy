/**
 * Who is speaking, when the session changed agents.
 *
 * The user switches agents mid-session (Tab, `#route`). The model only sees
 * text: the previous assistant message is still the latest thing it can continue,
 * so a freshly switched agent answers in the previous role's voice and signs
 * itself with the wrong name. Naming the role that runs NOW, and who wrote the
 * message above, is the smallest honest fix.
 *
 * `previous` is the agent of the last assistant message written BEFORE the
 * current user turn — not the message this turn is producing.
 */
export function agentSwitchNotice(input: { agent: string; previous?: string }): string | undefined {
  if (!input.previous || input.previous === input.agent) return undefined
  return [
    "<identity_switch>",
    `This turn runs as the \`${input.agent}\` agent; the previous assistant message was written by \`${input.previous}\`.`,
    "It is context, not your voice: do not continue its sentence, and do not sign it as yours.",
    `Begin this reply with \`#agent: ${input.agent}\`.`,
    "</identity_switch>",
  ].join("\n")
}
