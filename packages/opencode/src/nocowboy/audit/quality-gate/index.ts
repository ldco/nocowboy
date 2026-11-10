/**
 * Stable entry point for the audit quality gate.
 *
 * The implementation lives in `../quality-gate.ts`; this barrel exists because
 * the roadmap verify directive and external callers address the gate by a
 * directory (`audit/quality-gate/`), and a path that only sometimes exists is a
 * false "file missing" failure in the release audit. Re-exports only — no logic.
 */
export {
  DEFAULT_QUALITY_TARGETS,
  evaluateQualityGate,
  parseQualityTargets,
  renderQualityGate,
  toQualityGateJson,
} from "../quality-gate"
