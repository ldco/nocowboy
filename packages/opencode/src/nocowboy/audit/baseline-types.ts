/**
 * The baseline shape: accepted defects and the magnitude each carried.
 *
 * Kept apart from the read/write code so the comparison module can depend on the
 * types without a cycle.
 */

export interface AuditBaselineEntry {
  /** Stable finding id (`af_` + 32 hex). */
  id: string
  /** Rule that produced the finding, for reviewability. */
  ruleId: string
  /** Repository-relative path, for reviewability. */
  path: string
  /**
   * The magnitude accepted when this entry was recorded (lines for a file,
   * lines or decision points for a function). The stable id excludes it on
   * purpose, so without the number an accepted entry would be a permanent
   * exemption and the file could grow without ever failing a gate.
   */
  value?: number
}

export interface AuditBaseline {
  version: number
  findings: AuditBaselineEntry[]
}
