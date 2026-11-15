/**
 * Mint a human approval for the backlog import IN THE SERVER REALM.
 *
 * The toolbar dialog runs in the TUI thread, but the token is consumed by
 * session/prompt.ts in the server worker. A module Map is not shared across
 * realms, so a token minted in the TUI was always unknown here and the import
 * was refused with "no human approval" (2026-11-15). The main thread calls this
 * method over RPC; both ends then live in this realm.
 *
 * Total on purpose: Rpc.listen does not wrap handlers, and a throw would leave
 * the caller promise pending forever. The caller checks token/error.
 */
import { issueBacklogImportApproval } from "@/nocowboy/roadmap/backlog-import-guard"

export type BacklogApprovalReply = { token?: string; error?: string }

export function backlogApproval(input: { scope: string }): BacklogApprovalReply {
  try {
    return { token: issueBacklogImportApproval(input.scope) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
