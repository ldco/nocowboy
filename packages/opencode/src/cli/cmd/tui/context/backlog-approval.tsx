import type { BacklogImportScope } from "@/nocowboy/roadmap/backlog-scope"
import { createSimpleContext } from "./helper"

/**
 * Mints the human backlog-import approval in the server realm.
 *
 * The confirmation dialog runs in the TUI thread, but the one-shot token is
 * consumed by the server worker (session/prompt.ts). A module Map is not shared
 * across JS realms, so the provider is wired in thread.ts over the worker RPC:
 * mint and consume then happen in the realm that owns the token map.
 *
 * Absent in headless render tests (no worker): the toolbar cancels the import
 * instead of falling back to "import everything".
 */
export type BacklogApprovalMinter = (scope: BacklogImportScope) => Promise<string>

export const { use: useBacklogApproval, provider: BacklogApprovalProvider } = createSimpleContext({
  name: "BacklogApproval",
  init: (props: { mint?: BacklogApprovalMinter }) => ({ mint: props.mint }),
})
