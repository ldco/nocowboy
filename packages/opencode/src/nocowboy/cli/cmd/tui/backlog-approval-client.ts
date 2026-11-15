/**
 * Ask the server realm to mint the backlog-import approval.
 *
 * The token is consumed in the server worker, so it must be minted there: the
 * TUI thread and the worker do not share module state (2026-11-15). The mint is
 * bounded — a wedged worker must not hang the import button — and a refused mint
 * rejects instead of returning a token the server would not recognize.
 */
import { formatBacklogScope, type BacklogImportScope } from "@/nocowboy/roadmap/backlog-scope"
import { withTimeout } from "@/util/timeout"
import type { BacklogApprovalMinter } from "@tui/context/backlog-approval"

const MINT_TIMEOUT_MS = 5_000

export function createBacklogApprovalMinter(
  call: (input: { scope: string }) => Promise<{ token?: string; error?: string } | undefined>,
): BacklogApprovalMinter {
  return async (scope: BacklogImportScope) => {
    const result = await withTimeout(call({ scope: formatBacklogScope(scope) }), MINT_TIMEOUT_MS, "backlog approval timed out")
    if (!result?.token) throw new Error(result?.error ?? "backlog approval unavailable")
    return result.token
  }
}
