/**
 * JSON Schema (draft-07) for `AuditFinding`, published so detectors and
 * downstream consumers validate against the same contract the code enforces.
 */

import {
  AUDIT_FINDING_FIELDS,
  FINDING_CONFIDENCES,
  FINDING_DETECTORS,
  FINDING_SEVERITIES,
  REQUIREMENT_ID_PATTERN,
} from "./finding-contract"
export const FINDING_JSON_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://nocowboy.dev/schemas/audit-finding.json",
  title: "AuditFinding",
  type: "object",
  additionalProperties: false,
  required: [...AUDIT_FINDING_FIELDS],
  properties: {
    id: { type: "string", pattern: "^af_[0-9a-f]{32}$" },
    language: { type: "string", minLength: 1 },
    ruleId: { type: "string", minLength: 1 },
    ruleVersion: {
      type: "string",
      pattern: "^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$",
    },
    severity: { type: "string", enum: [...FINDING_SEVERITIES] },
    confidence: { type: "string", enum: [...FINDING_CONFIDENCES] },
    detector: { type: "string", enum: [...FINDING_DETECTORS] },
    path: { type: "string", minLength: 1 },
    line: { type: "integer", minimum: 1 },
    evidence: {
      type: "array",
      minItems: 1,
      items: { type: "string", minLength: 1 },
    },
    repro: { type: "string" },
    message: { type: "string", minLength: 1 },
    requirementId: { type: "string", pattern: "^req\\.[a-z0-9][a-z0-9._-]*$" },
    value: { type: "integer", minimum: 0 },
  },
} as const
