/**
 * Subject-rights and retention checks (152-ФЗ ст. 5, 14, 20, 21).
 *
 * The code can prove whether a self-service personal-data surface exposes a
 * deletion and an export route. It cannot prove the operator answers in time or
 * verifies identity; those are manual controls. Retention is the same shape: a
 * PII schema with no TTL/purge marker anywhere is a signal, not proof that data
 * is kept forever.
 */

import { LEGAL_RULE_IDS } from "./catalog"
import { piiSchemaHits } from "./pii"
import {
  codeOf,
  excerpt,
  findAll,
  fileCount,
  isDocPath,
  legalFinding,
  normalizePath,
  type LegalCheckOutput,
  type LegalFile,
} from "./patterns"

/**
 * Self-service subject routes only: `/me`, `/profile`, `/account`, `/my`,
 * `/personal-data`. A `/users/:id` admin route is deliberately excluded — it is
 * not the subject's own surface.
 */
const SUBJECT_PATH =
  /["'`]\/(?:api\/)?(?:me|profile|account|my|personal-data)(?:\/[^"'`]*)?["'`]/gi

const ROUTE_CONTEXT =
  /(?:\brouter\b|\bapp\b|\bserver\b|\bapi\b|@(?:Get|Post|Put|Patch|Delete)|\b(?:get|post|put|patch|delete)\s*\()/i

const DELETE_MARKER =
  /(?:\.\s*delete\s*\(|@Delete\s*\(|["']DELETE["']|\bDELETE\s+\/|method\s*:\s*["']DELETE["'])/i

const EXPORT_MARKER = /(?:export|download|my-data|data-export)/i

export interface SubjectRouteHit {
  path: string
  line: number
  text: string
}

/** Route declarations that expose the subject's own personal-data surface. */
export function subjectRouteHits(files: readonly LegalFile[]): SubjectRouteHit[] {
  const hits: SubjectRouteHit[] = []
  for (const file of files) {
    if (isDocPath(file.path)) continue
    if (!/\/(?:me|profile|account|my|personal-data)\b/i.test(file.source)) continue
    const path = normalizePath(file.path)
    const source = codeOf(file)
    for (const match of findAll(source, SUBJECT_PATH)) {
      const start = source.lastIndexOf("\n", match.index - 1) + 1
      const end = source.indexOf("\n", match.index)
      const lineText = source.slice(start, end === -1 ? source.length : end)
      if (!ROUTE_CONTEXT.test(lineText)) continue
      hits.push({ path, line: match.line, text: lineText })
    }
  }
  return hits
}

function hasRouteMarker(files: readonly LegalFile[], marker: RegExp): boolean {
  return files.some((file) => {
    const source = codeOf(file)
    return findAll(source, SUBJECT_PATH).some((match) => {
      const start = source.lastIndexOf("\n", match.index - 1) + 1
      const end = source.indexOf("\n", match.index)
      return marker.test(source.slice(start, end === -1 ? source.length : end))
    })
  })
}

function firstRoutesByFile(routes: readonly SubjectRouteHit[]): SubjectRouteHit[] {
  const first = new Map<string, SubjectRouteHit>()
  for (const route of routes) if (!first.has(route.path)) first.set(route.path, route)
  return [...first.values()]
}

/** Subject routes exist without a DELETE route (ст. 14, 20, 21). */
export function scanSubjectDelete(files: readonly LegalFile[]): LegalCheckOutput {
  const routes = subjectRouteHits(files)
  if (routes.length === 0) return { findings: [], files: 0 }
  const files_ = fileCount(routes.map((route) => route.path))
  if (hasRouteMarker(files, DELETE_MARKER)) return { findings: [], files: files_ }
  const findings = firstRoutesByFile(routes).map((route) =>
    legalFinding({
      ruleId: LEGAL_RULE_IDS.subjectDeleteMissing,
      path: route.path,
      line: route.line,
      symbol: "subject-delete",
      severity: "warning",
      confidence: "hypothesis",
      detail: excerpt(route.text),
      evidence: ["self-service personal-data routes exist, no subject-facing DELETE route was found"],
      message: "subject cannot delete their personal data through the API",
    }),
  )
  return { findings, files: files_ }
}

/** Subject routes exist without an export route (ст. 14, 20). */
export function scanSubjectExport(files: readonly LegalFile[]): LegalCheckOutput {
  const routes = subjectRouteHits(files)
  if (routes.length === 0) return { findings: [], files: 0 }
  const files_ = fileCount(routes.map((route) => route.path))
  if (hasRouteMarker(files, EXPORT_MARKER)) return { findings: [], files: files_ }
  const findings = firstRoutesByFile(routes).map((route) =>
    legalFinding({
      ruleId: LEGAL_RULE_IDS.subjectExportMissing,
      path: route.path,
      line: route.line,
      symbol: "subject-export",
      severity: "warning",
      confidence: "hypothesis",
      detail: excerpt(route.text),
      evidence: ["self-service personal-data routes exist, no export/download route was found"],
      message: "subject cannot export their personal data through the API",
    }),
  )
  return { findings, files: files_ }
}

const RETENTION_MARKER =
  /(?:retention|\bttl\b|expiresAt|expires_at|deleteAfter|delete_after|\bpurge\b|cleanup|scheduledDeletion|dataRetention|destroyAfter|destroy_after)/i

/** A PII schema/model exists and the tree declares no retention or purge rule. */
export function scanRetention(files: readonly LegalFile[]): LegalCheckOutput {
  const schemas = piiSchemaHits(files)
  if (schemas.length === 0) return { findings: [], files: 0 }
  const hasRetention = files.some(
    (file) => !isDocPath(file.path) && RETENTION_MARKER.test(file.source) && RETENTION_MARKER.test(codeOf(file)),
  )
  if (hasRetention) return { findings: [], files: schemas.length }
  const findings = schemas.map((schema) =>
    legalFinding({
      ruleId: LEGAL_RULE_IDS.retentionMissing,
      path: schema.path,
      line: schema.line,
      symbol: `retention:${schema.field.toLowerCase()}`,
      severity: "warning",
      confidence: "hypothesis",
      detail: excerpt(`PII field ${schema.field}`),
      evidence: ["no retention, TTL or purge marker in the audited tree"],
      message: "personal data has no declared retention or destruction rule",
    }),
  )
  return { findings, files: schemas.length }
}
