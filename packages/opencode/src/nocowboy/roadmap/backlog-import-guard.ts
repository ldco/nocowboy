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
import { readFileSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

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
 * NC-4: headless import through a one-shot marker *file* (the .run-go shape),
 * for scripts and cron that must not depend on the TUI. Two differences from
 * the memory token are deliberate:
 *
 * - The file is created by the OPERATOR (touch/create in a shell they own),
 *   not minted by the agent asking for an import — the same split as .run-go
 *   in NOCOWBOY-OPS. Without their marker, the CLI refuses exactly as before.
 * - It lives OUTSIDE the repo (e.g. ~/.cache/nocowboy/), so a stray `git clean`
 *   or checkout cannot manufacture one, and it expires the same way the
 *   in-memory token does (120 s here, same constant).
 *
 * The TUI/memory path is untouched: this is an additional channel, not a
 * replacement.
 */
export const BACKLOG_FILE_APPROVAL_DIR: string =
  process.env.NOCOWBOY_CACHE_DIR ?? join(tmpdir(), "nocowboy")

/** Human-readable pointer: full path of the marker file a human must create. */
export function backlogImportMarkerPath(scope: string, root: string): string {
  const name = `backlog-import-${scope.replace(/[^a-z0-9-]/gi, "_")}-${hashScopeName(root)}.go`
  return join(BACKLOG_FILE_APPROVAL_DIR, name)
}

function hashScopeName(root: string): string {
  // Short stable hash of the project root so two checked-out repos do not share
  // a marker: approving an import in A must not unlock the same scope in B.
  let hash = 0
  for (const ch of root) hash = (hash * 31 + ch.charCodeAt(0)) | 0
  return (hash >>> 0).toString(36)
}

type FileApproval = { scope: string; issuedAt: number }

/**
 * Bind an operator's marker file to exactly one scope and one window. Returns
 * `ok` only when the file exists, parses, matches the scope the caller wants
 * and is still fresh. On success the marker is consumed (removed) so a replayed
 * import needs a fresh human decision.
 */
export function consumeBacklogImportFileApproval(
  path: string,
  scope: string,
  now: number = Date.now(),
): { ok: boolean; reason?: string } {
  let raw: string
  try {
    raw = readFileSync(path, "utf-8").trim()
  } catch {
    return { ok: false, reason: "marker missing" }
  }
  // Any attempt that reads the marker consumes it, success or not: a marker
  // that was probed with the wrong scope must not stay valid for a later
  // retry with the right one. Same fail-closed contract as the memory token.
  try {
    unlinkSync(path)
  } catch {
    /* consumed by the caller earlier — still a valid confirmation */
  }
  let parsed: FileApproval
  try {
    parsed = JSON.parse(raw) as FileApproval
  } catch {
    return { ok: false, reason: "marker unparseable" }
  }
  if (typeof parsed.scope !== "string" || typeof parsed.issuedAt !== "number") {
    return { ok: false, reason: "marker malformed" }
  }
  if (parsed.scope !== scope) return { ok: false, reason: "marker scope mismatch" }
  if (now > parsed.issuedAt + BACKLOG_APPROVAL_TTL_MS) return { ok: false, reason: "marker expired" }
  return { ok: true }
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
