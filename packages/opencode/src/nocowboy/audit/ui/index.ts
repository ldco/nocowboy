/** UI/UX and accessibility audit domain (WCAG 2.2): catalog, checks, semantic seam, report. */

export {
  UI_CATEGORIES,
  UI_MANUAL_CONTROLS,
  UI_REPRO,
  UI_RULES,
  UI_RULE_DESCRIPTORS,
  UI_RULE_IDS,
  UI_RULE_VERSION,
  UI_SEMANTIC_CLASSES,
  semanticClassOf,
  uiRule,
  type UiCategory,
  type UiCategoryId,
  type UiFileKind,
  type UiManualControl,
  type UiRule,
  type UiRuleId,
  type UiSemanticClass,
} from "./catalog"
export {
  scanAriaHiddenFocusable,
  scanAriaRoles,
  scanContrast,
  scanEmptyAriaLabel,
  scanFocusOutline,
  scanFormControlLabels,
  scanHeadingOrder,
  scanIconButtonLabel,
  scanImageAlt,
  scanReducedMotion,
  scanRedundantAlt,
  scanSkipLink,
  scanTableHeaders,
} from "./accessibility"
export { contrastRatio, formatRatio, isLargeText, parseColor, relativeLuminance, type Rgb } from "./contrast"
export { scanDestructiveConfirm, scanDestructiveStyling, scanDestructiveUndo } from "./dangerous"
export { uiFinding, uiLanguage, type UiFindingInput } from "./findings"
export { scanAutocomplete, scanErrorIdentification, scanFormDoubleSubmit, scanFormFeedback, scanLabelFor } from "./forms"
export {
  scanDateLocale,
  scanHardcodedStrings,
  scanNumberFormat,
  scanPlurals,
  scanRtlDirection,
  scanRtlPhysicalProperties,
  scanTextOverflow,
} from "./i18n"
export {
  scanClickKeyboard,
  scanDialogEscape,
  scanDialogFocusReturn,
  scanDialogFocusTrap,
  scanInteractiveRole,
  scanTabindex,
} from "./keyboard"
export {
  UI_CODE_HEADING,
  UI_MANUAL_HEADING,
  UI_SCREENSHOT_HEADING,
  UI_SECTION_HEADING,
  UI_SEMANTIC_HEADING,
  renderUiSection,
} from "./report"
export {
  scanFixedWidth,
  scanOrientation,
  scanSafeArea,
  scanTouchTargets,
  scanViewportMissing,
  scanViewportZoom,
} from "./responsive"
export {
  analyzeUiFiles,
  parseUiAttestationText,
  parseUiAttestations,
  runUiAudit,
  uiAttestationProblem,
  type UiAttestation,
  type UiAuditOptions,
  type UiCategoryReport,
  type UiCheckCoverage,
  type UiControlStatus,
  type UiRejectedAttestation,
  type UiResult,
  type UiScanOptions,
  type UiUncheckedZone,
} from "./scanner"
export {
  UI_SCREENSHOT_DIR,
  UI_SCREENSHOT_STATES,
  analyzeScreenshots,
  discoverUiScreenshots,
  type UiScreenshotArtifact,
  type UiScreenshotState,
  type UiScreenshotStatus,
} from "./screenshots"
export {
  UI_SEMANTIC_RULE_IDS,
  analyzeUiSemantics,
  renderUiSemanticSection,
  type UiSemanticAgent,
  type UiSemanticAgentRequest,
  type UiSemanticResult,
} from "./semantic"
export {
  scanAsyncState,
  scanEmptyState,
  scanErrorRetry,
  scanLoadingBlank,
  scanOffline,
  scanPartialState,
  scanPermissionDenied,
} from "./states"
export {
  commentSpans,
  contentOffset,
  evidenceAt,
  excerpt,
  extensionOf,
  findAll,
  findTags,
  isDocumentPath,
  isManifestPath,
  isMarkupPath,
  isStylePath,
  lineOf,
  maskComments,
  masked,
  normalizePath,
  parseAttributes,
  parseDeclarations,
  unterminatedComment,
  visibleText,
  type CommentSpan,
  type Declaration,
  type ParsedTag,
  type UiFile,
  type UiTag,
} from "./text"
