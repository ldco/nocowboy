/**
 * Cross-service topology review.
 *
 * These checks need the whole repository rather than one config file:
 *   - a data store declared in deployment config with no backup definition
 *     anywhere (missing backups);
 *   - a deployment config that connects to a data store or broker over a plain
 *     protocol (`postgres://`, `redis://`, `mongodb://`, `amqp://`) with no TLS
 *     (no TLS between services).
 *
 * Both are `hypothesis` findings: a repository may keep backups outside the
 * tree, so the evidence names exactly what was searched and what was absent.
 */

import type { AuditFinding } from "../../finding"
import { baseName, normalizePath } from "../../contract/domain/source"
import { isInfraScopePath } from "../../capability"
import { INFRA_RULE_IDS } from "../rules"
import { allLineMatches, infraFinding } from "../checks"
import type { DetectedInfraTool, InfraFile } from "../types"
import { isComposePath, isCronFile, isKubernetesFile, isSystemdPath } from "../detect"

const DATA_STORES: ReadonlySet<string> = new Set(["postgres", "mysql", "mongo", "redis"])
const BACKUP_SIGNAL = /\b(?:pg_dump|pg_basebackup|mysqldump|mongodump|redis-cli\s+--rdb|barman|wal-g|restic|velero)\b|^\s*backup\s*:/im

const CONNECTION_STRINGS: ReadonlyArray<{ tool: string; pattern: RegExp; requires: RegExp }> = [
  { tool: "postgres", pattern: /\bpostgres(?:ql)?:\/\/[^\s"'`]+/g, requires: /sslmode=(?:require|verify-ca|verify-full)/ },
  { tool: "redis", pattern: /\brediss?:\/\/[^\s"'`]+/g, requires: /^rediss:\/\// },
  { tool: "mongo", pattern: /\bmongodb:\/\/[^\s"'`]+/g, requires: /\btls=true\b/ },
  { tool: "mysql", pattern: /\bmysql:\/\/[^\s"'`]+/g, requires: /(?:tls=true|ssl-mode=REQUIRED)/i },
  { tool: "rabbitmq", pattern: /\bamqps?:\/\/[^\s"'`]+/g, requires: /^amqps:\/\// },
]

function isDeploymentConfig(file: InfraFile): boolean {
  const base = baseName(file.path)
  return isComposePath(file.path) || isKubernetesFile(file) || /^\.env\.(?:example|sample|template)$/.test(base)
}

function isBackupSource(file: InfraFile): boolean {
  return isInfraScopePath(file.path) || isComposePath(file.path) || isKubernetesFile(file) || isSystemdPath(file.path) || isCronFile(file)
}

function backupFiles(files: readonly InfraFile[]): string[] {
  return files.filter((file) => isBackupSource(file) && BACKUP_SIGNAL.test(file.source)).map((file) => normalizePath(file.path)).sort()
}

/** Findings for missing backups and plain-protocol connections. */
export function analyzeTopology(files: readonly InfraFile[], detected: readonly DetectedInfraTool[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  const backups = backupFiles(files)

  for (const tool of detected) {
    if (!DATA_STORES.has(tool.id)) continue
    const infra = tool.files.filter((path) => isComposePath(path) || /(?:^|\/)(?:postgresql\.conf|pg_hba\.conf|my\.cnf|redis\.conf|mongod\.conf)$/.test(path))
    if (infra.length === 0) continue
    if (backups.length > 0) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.topology.missingBackup,
        path: infra[0] ?? tool.files[0] ?? tool.id,
        line: 1,
        message: `${tool.id} is deployed with no backup definition in the repository`,
        evidence: [
          `${tool.title} detected in ${infra.join(", ")}`,
          "searched the devops config for pg_dump/mysqldump/mongodump/redis-cli --rdb/restic/velero/backup: found none",
          "add a backup job and a restore drill, or record an attestation",
        ],
        symbol: `backup:${tool.id}`,
      }),
    )
  }

  for (const file of files) {
    if (!isDeploymentConfig(file)) continue
    for (const entry of CONNECTION_STRINGS) {
      for (const hit of allLineMatches(file.source, entry.pattern)) {
        if (entry.requires.test(hit.match[0])) continue
        findings.push(
          infraFinding({
            ruleId: INFRA_RULE_IDS.topology.insecureConnectionString,
            path: file.path,
            line: hit.line,
            message: `${entry.tool} is reached over an unencrypted connection`,
            evidence: [hit.match[0].slice(0, 160), "enable TLS on the connection string"],
            symbol: `insecure-conn:${entry.tool}:${hit.line}`,
          }),
        )
      }
    }
  }
  return findings
}
