/**
 * Human-intent guard for the backlog import.
 *
 * docs/backlog/ is a human inbox: files move out of it into
 * docs/roadmap.json only when a person confirms the exact unit. Two gates
 * enforce that, and neither is a prompt rule:
 *
 * 1. A one-shot approval token minted by the toolbar dialog. The token is bound
 *    to the unit the person chose, lives in server-process memory, is 32 random
 *    bytes, expires, and is consumed once. The workspace.import-backlog RPC
 *    refuses without it, so a bare session.command from an agent or an SDK
 *    cannot import, and a model has no endpoint to mint one.
 *
 *    The token must be minted in the SAME JS realm that consumes it. The TUI
 *    runs in the main thread while the server runs in a Worker, and a module
 *    Map is not shared across realms: minting in the TUI produced a token the
 *    server never saw, so the import button answered "no human approval"
 *    forever (2026-11-15). The main thread therefore asks the worker for a
 *    token through the backlogApproval RPC, and the worker mints it here.
 * 2. The CLI refuses unconditionally: a pty wrapper defeats a TTY check, so the
 *    command stays only to explain where the control lives.
 *
 * Why this exists: on 2026-11-13 a stray mouse-up on the import glyph imported
 * 84 tickets (an entire release) with no dialog, no confirmation and no human
 * decision. Both halves were missing: the click guard and the intent gate.
 */
import { randomBytes } from "node:crypto"

/** How long a confirmed dialog stays valid before the token is worthless. */
export const BACKLOG_APPROVAL_TTL_MS = 120_000

/**
 * The single prefix every pre-import refusal starts with. The TUI classifies a
 * local answer by it, so a refused import is never reported as done.
 */
export const BACKLOG_IMPORT_REJECTION = "Backlog ingestion rejected"

type Approval = {
  expiresAt: number
  /** Serialized import scope (all, files, dir:<name>) the person confirmed. */
  scope: string
}

const approvals = new Map<string, Approval>()

/**
 * Mint a one-shot approval for the unit the dialog just confirmed. The scope is
 * stored with the token: a person who approved dir:1.8.6 must not end up
 * importing all, so the consume side requires the same scope back.
 */
export function issueBacklogImportApproval(scope: string, now: number = Date.now()): string {
  prune(now)
  const token = randomBytes(32).toString("hex")
  approvals.set(token, { expiresAt: now + BACKLOG_APPROVAL_TTL_MS, scope })
  return token
}

/**
 * Take the approval. There is no partial answer: absent, unknown, already used,
 * expired and a scope that differs from the confirmed one all mean "no". A
 * consumed token never comes back, so a replayed RPC is refused.
 */
export function consumeBacklogImportApproval(
  token: string | undefined,
  scope: string,
  now: number = Date.now(),
): boolean {
  if (!token) return false
  const entry = approvals.get(token)
  if (entry === undefined) return false
  approvals.delete(token)
  if (now > entry.expiresAt) return false
  return entry.scope === scope
}

/** Test hook: forget every outstanding approval. */
export function resetBacklogImportApprovals(): void {
  approvals.clear()
}

/**
 * Why the CLI cannot import at all.
 *
 * A terminal check was not enough: the script utility allocates a pty, so
 * process.stdin.isTTY is true and a piped answer satisfies a naive prompt. An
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
  for (const [token, entry] of approvals) {
    if (now > entry.expiresAt) approvals.delete(token)
  }
}
