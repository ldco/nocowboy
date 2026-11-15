/**
 * Ask which unit to import, then build the command the toolbar dispatches.
 *
 * The dialog is always shown: the answer to "what will move out of a human
 * inbox" must be a person's choice, and the chosen scope travels with the
 * server-minted approval. Dismissing resolves undefined, which cancels — there
 * is no "one unit, so skip the dialog" path.
 */
import type { DialogContext } from "@tui/ui/dialog"
import type { BacklogApprovalMinter } from "@tui/context/backlog-approval"
import { openBacklogImportDialog } from "./dialog-backlog-import"
import { prepareBacklogImport } from "./backlog-import-prepare"
import type { BacklogListing } from "./workspace-actions"

export function requestBacklogImport(input: {
  dialog: DialogContext
  listing: BacklogListing
  mint?: BacklogApprovalMinter
}): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value?: string) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    openBacklogImportDialog({
      dialog: input.dialog,
      listing: input.listing,
      onSelect: async (scope) => finish(await prepareBacklogImport({ scope, mint: input.mint })),
      onDismiss: () => finish(undefined),
    })
  })
}
