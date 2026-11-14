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
 * 2. The CLI refuses unconditionally: a pty wrapper defeats a TTY check, so the
 *    command stays only to explain where the control lives.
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
 * Why the CLI cannot import at all.
 *
 * A terminal check was not enough: `script -qec '<cmd>' /dev/null` allocates a
 * pty, so `process.stdin.isTTY` is true and a piped "y" answers the prompt. An
 * agent with a shell imported 47 tickets that way (2026-11-14). The CLI path is
 * therefore closed: the TUI control is the only entry point, and it mints the
 * one-shot approval the RPC requires.
 */
export function cliImportRefusal(): string {
  return [
    "Backlog import is not available from the command line.",
    "docs/backlog/ is a human inbox: press the import control in the TUI and choose the unit to move.",
  ].join("\n")
}

function prune(now: number): void {
  for (const [token, expiresAt] of approvals) {
    if (now > expiresAt) approvals.delete(token)
  }
}
