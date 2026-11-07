/** Framework-manifest detector: unpinned dependencies (stack signals live in `stack.ts`). */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]

function lineOfKey(source: string, key: string): number {
  const index = source.indexOf(key)
  return index === -1 ? 0 : index
}

function packageJsonFindings(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const section of SECTIONS) {
    const block = new RegExp(`"${section}"\\s*:\\s*\\{([\\s\\S]*?)\\}`, "i").exec(context.source)
    if (!block) continue
    for (const dependency of matches(block[1], /"([^"]+)"\s*:\s*"([^"]*)"/g)) {
      const version = dependency[2]
      if (version !== "" && version !== "*" && version !== "latest") continue
      const offset = block.index + lineOfKey(block[1], `"${dependency[1]}"`)
      findings.push(
        emit(context, "asset/manifest-unpinned-dependency", offset, `dependency ${dependency[1]} is unpinned`, [dependency[0]], dependency[1]),
      )
    }
  }
  return findings
}

export function scanManifest(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  if ((context.path.split("/").pop() ?? "").toLowerCase() === "package.json") findings.push(...packageJsonFindings(context))
  for (const match of matches(context.source, /^\s*([A-Za-z0-9_-]+)\s*=\s*["']\*["']/gm)) {
    findings.push(emit(context, "asset/manifest-unpinned-dependency", match.index, `dependency ${match[1]} is unpinned`, [match[0].trim()], match[1]))
  }
  for (const match of matches(context.source, /Version\s*=\s*"\*"/gi)) {
    findings.push(emit(context, "asset/manifest-unpinned-dependency", match.index, "package reference is unpinned", [match[0]], "Version"))
  }
  if ((context.path.split("/").pop() ?? "").toLowerCase() === "gemfile") {
    for (const match of matches(context.source, /^\s*gem\s+["']([^"']+)["']\s*$/gm)) {
      findings.push(emit(context, "asset/manifest-unpinned-dependency", match.index, `gem ${match[1]} is unpinned`, [match[0].trim()], match[1]))
    }
  }
  return findings
}
