export { KiloIndexingPlugin, default } from "./plugin.js"
export { IndexingConfig, toIndexingConfigInput } from "./config.js"
export { hasIndexingPlugin, isIndexingPlugin, normalizePluginName, INDEXING_PLUGIN_NAMES } from "./detect.js"
export {
  INDEXING_STATUS_STATES,
  IndexingStatus,
  IndexingStatusState,
  disabledIndexingStatus,
  normalizeIndexingStatus,
} from "./status.js"

export type { IndexingConfig as IndexingConfigInfo } from "./config.js"
export type { IndexingStatus as IndexingStatusInfo, IndexingStatusState as IndexingStatusStateInfo } from "./status.js"

// Structured AST extraction (knowledge-graph engine): definitions + call edges.
export {
  parseDefinitionsForFile,
  parseCallEdgesForFile,
  parseFileStructure,
  parseReferenceEdgesForFile,
  MODULE_SCOPE,
} from "./tree-sitter/ast.js"
// The extension catalog tree-sitter recognises; the audit language matrix is
// derived from it so a newly supported extension cannot be silently skipped.
export { extensions } from "./tree-sitter/index.js"
export type { AstDefinition, AstCallEdge, AstFileStructure } from "./tree-sitter/ast.js"
export { parseTokensForFile } from "./tree-sitter/tokens.js"
export type { AstToken } from "./tree-sitter/tokens.js"
