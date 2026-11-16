/**
 * Ask which unit to import, then build the command the toolbar dispatches.
 *
 * The dialog is always shown: the answer to "what will move out of a human
 * inbox" must be a person's choice, and the chosen scope travels with the
 * server-minted approval. Dismissing resolves undefined, which cancels — there
 * is no "one unit, so skip the dialog" path.
 *
 * The approval is minted over a worker RPC and is therefore asynchronous, while
 * `dialog.clear()` fires the dialog's onClose synchronously right after the
 * choice. Treating that close as a dismissal resolved undefined first and the
 * import never started — the toolbar button "did nothing" (2026-11-17). A made
 * choice is therefore recorded before awaiting, and only a close that happens
 * without a choice cancels.
 */
import type { DialogContext } from "@tui/ui/dialog"
import type { BacklogApprovalMinter } from "@tui/context/backlog-approval"
import { openBacklogImportDialog } from "./dialog-backlog-import"
import { prepareBacklogImport, type BacklogImportOutcome } from "./backlog-import-prepare"
import type { BacklogListing } from "./workspace-actions"

export function requestBacklogImport(input: {
  dialog: DialogContext
  listing: BacklogListing
  mint?: BacklogApprovalMinter
}): Promise<BacklogImportOutcome | undefined> {
  return new Promise((resolve) => {
    let settled = false
    let chosen = false
    const finish = (value?: BacklogImportOutcome) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    openBacklogImportDialog({
      dialog: input.dialog,
      listing: input.listing,
      onSelect: (scope) => {
        chosen = true
        void prepareBacklogImport({ scope, mint: input.mint }).then(finish)
      },
      onDismiss: () => {
        if (!chosen) finish(undefined)
      },
    })
  })
}
