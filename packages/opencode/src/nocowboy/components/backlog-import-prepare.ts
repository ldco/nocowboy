/**
 * Turn a confirmed dialog choice into the command the toolbar dispatches.
 *
 * The approval token must be minted in the server realm that consumes it: the
 * TUI thread and the server worker do not share module state, so a locally
 * minted token was invisible to the server and every import was refused
 * (2026-11-15). No mint channel (headless render tests) or a failed mint cancels
 * the import instead of falling back to "import everything".
 */
import { formatBacklogImportRequest, type BacklogImportScope } from "@/nocowboy/roadmap/backlog-scope"
import type { BacklogApprovalMinter } from "@tui/context/backlog-approval"

export async function prepareBacklogImport(input: {
  scope: BacklogImportScope
  mint?: BacklogApprovalMinter
}): Promise<string | undefined> {
  const token = input.mint ? await input.mint(input.scope).catch(() => undefined) : undefined
  return token ? formatBacklogImportRequest(input.scope, token) : undefined
}
