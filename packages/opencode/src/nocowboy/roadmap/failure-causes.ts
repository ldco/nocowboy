/**
 * Who owns a failed verify directive: a person, the machine, or the item's code.
 *
 * Split out of `remediation.ts` (ADR-031 D3) so the patterns have one home and
 * the classifier can grow a vocabulary without growing a baselined file. Every
 * pattern here was measured, not guessed: PM4 re-opened an item whose evidence
 * was `i18n/system-seed.json … missing from the translations table — run
 * pnpm run db:seed`, and escalated another for `IndexedDB open failed` inside a
 * vitest worker. Neither cause lives in the item's code.
 */

/**
 * Causes the harness cannot obtain by acting: a credential, a release, a
 * destructive operation, an external access grant, a product call.
 */
export const HUMAN_CAUSES: readonly RegExp[] = [
  /\bcredential|\bsecret\b|api[ _-]?key|access[ _-]?token|password|passphrase/i,
  /\brelease\b|\bpublish\b|\bdeploy\b|registry|npm publish|docker push/i,
  /\bdelete\b|\bdrop\b|destroy|purge|force[- ]push|rm -rf|truncate table/i,
  /access denied|permission denied|\b403\b|forbidden|\blogin\b|2fa|otp/i,
  /product decision|owner decision|needs approval|awaiting approval|please decide/i,
]

/**
 * Machine state, not code: an unseeded database, an unavailable browser storage,
 * a busy port, a missing service, a full disk. A worker cannot fix these by
 * editing the item, and a retry on the same machine reproduces them exactly.
 */
export const ENVIRONMENT_CAUSES: readonly RegExp[] = [
  /\bmissing from the translations table\b|\bdb:seed\b|\bseed (the )?(data|database|dataset)\b/i,
  /\bindexeddb\b|\bindexed db\b|\bopfs\b|\blocalstorage\b|\bsessionstorage\b/i,
  /\beaddrinuse\b|address already in use|\bport \d+ (is )?(already )?in use\b/i,
  /\beconnrefused\b|connection refused|could not connect|connect etimedout|network is unreachable|no such host|getaddrinfo/i,
  /\bdatabase is locked\b|\bsqlite_busy\b|\bdeadlock detected\b/i,
  /\benospc\b|no space left on device|out of memory|\boom[- ]?kill|\bsigkill\b/i,
  /cannot connect to the docker daemon|docker daemon|container runtime (is )?(not )?available/i,
  /browser has been closed|target (page|context|browser) .{0,40}closed|failed to launch browser|executable doesn't exist at .{0,120}browser/i,
]

/**
 * Our own marker for "this command already proved itself on this exact code
 * tree": the same tree cannot produce two verdicts, so a second failure is not
 * evidence against the item and a retry cannot change it.
 */
export const FLAKE_MARKER = "flake: the same command already ran on this code tree"

/** A matched human cause wins over any machine evidence. */
export function isHumanCause(text: string): boolean {
  return text.length > 0 && HUMAN_CAUSES.some((cause) => cause.test(text))
}

/** True when the evidence names machine state rather than the item's code. */
export function isEnvironmentCause(text: string): boolean {
  return text.length > 0 && ENVIRONMENT_CAUSES.some((cause) => cause.test(text))
}
