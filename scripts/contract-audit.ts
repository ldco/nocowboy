#!/usr/bin/env bun
/**
 * contract-audit.ts — run the contract-drift rules and print findings.
 *
 * Exit code is 1 when a critical or error finding exists, so the script can be
 * a roadmap verify directive and a CI gate.
 */

import { join } from "node:path"
import {
  renderContractAuditText,
  runContractAudit,
} from "../packages/opencode/src/nocowboy/audit/rules/contract"

const root = join(import.meta.dir, "..")
const result = runContractAudit(root)
console.log(renderContractAuditText(result))
process.exitCode = result.findings.some((finding) => finding.severity === "critical" || finding.severity === "error")
  ? 1
  : 0
