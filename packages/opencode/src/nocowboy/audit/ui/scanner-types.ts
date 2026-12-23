/**
 * Types shared by the UI/UX runner and the unchecked-zone collectors.
 *
 * A leaf module: scanner-unchecked imports these and scanner imports both.
 * While these types lived in scanner.ts, scanner-unchecked imported them back
 * and the two files closed an import cycle (graph/import-cycles).
 */

import type { UiCategoryId } from "./catalog"

export interface UiAttestation {
  controlId: string
  witness: string
  date: string
  reference: string
}

export interface UiCheckCoverage {
  ruleId: string
  category: UiCategoryId
  wcag: string
  status: "checked" | "empty" | "unchecked"
  files: number
  findings: number
  reason?: string
}

export interface UiControlStatus {
  id: string
  title: string
  wcag: string
  status: "checked" | "unchecked"
  reason?: string
  attestation?: UiAttestation
}

export interface UiUncheckedZone {
  id: string
  reason: string
}
