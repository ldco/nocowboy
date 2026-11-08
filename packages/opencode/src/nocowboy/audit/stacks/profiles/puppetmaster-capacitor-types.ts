/** Capacitor profile result shapes shared by the scanner and native checks. */

import type { AuditFinding } from "../../finding"

export interface CapacitorCheck {
  id: string
  status: "pass" | "fail" | "unchecked"
  evidence: readonly string[]
}

export interface CapacitorReport {
  detected: boolean
  configPath?: string
  appId: string | null
  webDir: string | null
  androidScheme: string | null
  allowMixedContent: boolean | null
  nativeBuild: "built" | "unchecked"
  checks: CapacitorCheck[]
  findings: AuditFinding[]
}
