/**
 * Turn a confirmed dialog choice into the command the toolbar dispatches.
 *
 * The approval token must be minted in the server realm that consumes it: the
 * TUI thread and the server worker do not share module state, so a locally
 * minted token was invisible to the server and every import was refused
 * (2026-11-15). A missing mint channel or a failed mint is reported to the
 * caller instead of cancelling silently: an import that never starts must say
 * why (2026-11-17, the toolbar button "did nothing").
 */
import { formatBacklogImportRequest, type BacklogImportScope } from "@/nocowboy/roadmap/backlog-scope"
import type { BacklogApprovalMinter } from "@tui/context/backlog-approval"

/** The dispatch string, or the reason the import was not started. */
export type BacklogImportOutcome = { command: string } | { error: string }

export async function prepareBacklogImport(input: {
  scope: BacklogImportScope
  mint?: BacklogApprovalMinter
}): Promise<BacklogImportOutcome> {
  if (!input.mint) return { error: "no approval channel in this build" }
  try {
    const token = await input.mint(input.scope)
    if (!token) return { error: "the server did not mint an approval" }
    return { command: formatBacklogImportRequest(input.scope, token) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
