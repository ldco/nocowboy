/**
 * Human-intent guard for the backlog import.
 *
 * `docs/backlog/` is a human inbox: files move out of it into
 * `docs/roadmap.json` only when a person confirms the exact unit. Two gates
 * enforce that, and neither is a prompt rule:
 *
 * 1. A one-shot approval token minted by the toolbar dialog. The token lives in
 *    process memory, is 32 random bytes, expires, and is consumed once. The
 *    `workspace.import-backlog` RPC refuses without it — so a bare
 *    `session.command` from an agent or an SDK cannot import, and a model has no
 *    endpoint to mint one.
 * 2. The CLI refuses unless stdin is an interactive terminal, because an agent
 *    tool call never has one. There is no bypass flag.
 *
 * Why this exists: on 2026-11-13 a stray mouse-up on the import glyph imported
 * 84 tickets (an entire release) with no dialog, no confirmation and no human
 * decision. Both halves were missing — the click guard and the intent gate.
 */
import { randomBytes } from "node:crypto"

/** How long a confirmed dialog stays valid before the token is worthless. */
export const BACKLOG_APPROVAL_TTL_MS = 120_000

const approvals = new Map<string, number>()

/** Mint a one-shot approval for the import that the dialog just confirmed. */
export function issueBacklogImportApproval(now: number = Date.now()): string {
  prune(now)
  const token = randomBytes(32).toString("hex")
  approvals.set(token, now + BACKLOG_APPROVAL_TTL_MS)
  return token
}

/**
 * Take the approval. `false` covers every "no": absent, unknown, already used,
 * expired. A consumed token never comes back, so a replayed RPC is refused.
 */
export function consumeBacklogImportApproval(token: string | undefined, now: number = Date.now()): boolean {
  if (!token) return false
  const expiresAt = approvals.get(token)
  if (expiresAt === undefined) return false
  approvals.delete(token)
  return now <= expiresAt
}

/** Test hook: forget every outstanding approval. */
export function resetBacklogImportApprovals(): void {
  approvals.clear()
}

/**
 * Why a non-interactive caller may not run `nocowboy roadmap import`, or
 * `undefined` when the caller is a human terminal.
 */
export function interactiveImportRefusal(isTTY: boolean): string | undefined {
  if (isTTY) return undefined
  return [
    "Backlog import refused: stdin is not an interactive terminal.",
    "docs/backlog/ is a human inbox — run `nocowboy roadmap import` yourself, or press the import control in the TUI.",
  ].join("\n")
}

function prune(now: number): void {
  for (const [token, expiresAt] of approvals) {
    if (now > expiresAt) approvals.delete(token)
  }
}
