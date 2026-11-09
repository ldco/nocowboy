/** StackPack architecture: reusable language + framework packages. */

export * from "./types"
export {
  STACK_CATALOG,
  STACK_RULES,
  implementedStackIds,
  stackCatalogEntry,
  type StackCatalogEntry,
  type StackRegistryRule,
} from "./catalog"
export {
  detectStacks,
  listStackPaths,
  owningPackageRoot,
  readStackDetectionInput,
  stackManifestPaths,
  type StackDetectionInput,
} from "./detect"
export {
  isStackSourcePath,
  runStackAudit,
  scanStack,
  scanStackFile,
  stackRuleDescriptors,
  type StackAuditOptions,
  type StackAuditResult,
  type StackPackLookup,
} from "./scan"
export {
  createStackPackRegistry,
  defaultStackPackLoaders,
  StackPackRegistry,
  type CreateStackPackRegistryOptions,
} from "./registry"
export {
  compileLocalStackPack,
  discoverLocalStackPacks,
  LOCAL_STACKS_DIR,
  LocalStackPackError,
  type LocalStackDiscovery,
  type LocalStackDiscoveryError,
} from "./local"
export {
  defaultStackConformanceRegistry,
  MissingStackConformanceError,
  runStackConformance,
  STACK_CONFORMANCE_SUITE,
  STACK_CONFORMANCE_SUITE_ID,
  STACK_CONFORMANCE_SUITE_VERSION,
  StackConformanceRegistry,
  StackPackConformanceError,
  type StackConformanceCheck,
  type StackConformanceInput,
  type StackConformanceIssue,
  type StackConformanceSuite,
} from "./conformance"
export { renderMobileSection, renderRustGuiSection, renderStackSection, renderStackSummary } from "./report"
export {
  RUST_GUI_PACK,
  RUST_GUI_TARGETS,
  rustGuiDetected,
  rustGuiTargetMatrix,
  type RustGuiTarget,
  type RustGuiTargetInput,
  type RustGuiTargetRow,
  type RustGuiTargetStatus,
} from "./packs/rust-gui"
