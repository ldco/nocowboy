/**
 * Audit context engine — bounded source context for the semantic pass.
 *
 * The module is deliberately small and pure: a reader supplies text, the
 * builder selects and budgets it, the renderer turns the bundle into prompt
 * text, and the stack table supplies framework boundaries. The semantic runner
 * carries the bundle in its slice, so the agent sees the same structure the
 * hash was computed over.
 */

export { buildAuditContext } from "./build"
export {
  CONTEXT_EXTENSIONS,
  DOC_EXTENSIONS,
  CONFIG_BASENAMES,
  MAX_CONTEXT_FILE_BYTES,
  createFileSourceReader,
  createMapSourceReader,
  isContextCandidate,
  isContextConfigPath,
  listContextFiles,
} from "./reader"
export { redactSecrets, type RedactionResult } from "./secrets"
export {
  classifyFileBoundary,
  describeStackBoundary,
  detectStackPackBoundaries,
  resolveStackPackBoundaries,
} from "./stackpack"
export { SOURCE_CONTEXT_SECTION, renderAuditContext, renderContextDiff, renderContextSnippet } from "./render"
export {
  CONTEXT_REASONS,
  DEFAULT_CONTEXT_BUDGET,
  type BuildAuditContextOptions,
  type ContextBudget,
  type ContextBoundary,
  type ContextBundle,
  type ContextCallChain,
  type ContextDefinition,
  type ContextDiff,
  type ContextDiffInput,
  type ContextReason,
  type ContextSnippet,
  type ContextSourceReader,
  type StackPackBoundary,
} from "./types"
