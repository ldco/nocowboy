/**
 * UI/UX and accessibility checklist (WCAG 2.2).
 *
 * The catalog is the single source of truth for this domain: every rule names
 * the WCAG success criterion it checks, the category it reports under, and the
 * evidence a detector must produce. A category is valid only when it names at
 * least one rule or manual control; the test suite refuses an empty category.
 *
 * `blockingEligible` is set only where the pattern is proof on its own (a
 * missing text alternative, a control without an accessible name, a positive
 * tabindex, a disabled zoom, a measured contrast failure) and the clean corpus
 * keeps the rule silent. Everything else stays a hypothesis: a component may
 * receive the missing attribute from a parent or a design-system wrapper.
 *
 * The catalog imports finding types only; it stays free of filesystem and
 * detector code so `registry.ts` can read it without an import cycle.
 */

import type { DomainRuleDescriptor } from "../contract/domain/types"
import type { FindingDetector } from "../finding"

export const UI_RULE_VERSION = "1.0.0"
export const UI_REPRO = "nocowboy audit project-audit --report"

export const UI_RULE_IDS = {
  // Accessibility: text alternatives, labels, ARIA, structure, contrast, focus.
  imgAltMissing: "a11y/img-alt-missing",
  imgAltRedundant: "a11y/img-alt-redundant",
  formControlLabelMissing: "a11y/form-control-label-missing",
  ariaLabelEmpty: "a11y/aria-label-empty",
  ariaRoleInvalid: "a11y/aria-role-invalid",
  ariaHiddenFocusable: "a11y/aria-hidden-focusable",
  positiveTabindex: "a11y/positive-tabindex",
  headingOrder: "a11y/heading-order",
  tableHeaderMissing: "a11y/table-header-missing",
  contrastInsufficient: "a11y/contrast-insufficient",
  focusOutlineRemoved: "a11y/focus-outline-removed",
  reducedMotionMissing: "a11y/reduced-motion-missing",
  skipLinkMissing: "a11y/skip-link-missing",
  iconButtonNoLabel: "a11y/icon-button-no-label",
  errorIdentificationMissing: "a11y/error-identification-missing",
  // Keyboard and focus management.
  interactiveNoRole: "a11y/interactive-no-role",
  clickNoKeyboard: "a11y/click-no-keyboard",
  dialogNoFocusTrap: "a11y/dialog-no-focus-trap",
  dialogNoEscape: "a11y/dialog-no-escape",
  dialogNoFocusReturn: "a11y/dialog-no-focus-return",
  // States.
  asyncStateMissing: "ui/async-state-missing",
  loadingBlankScreen: "ui/loading-blank-screen",
  errorStateNoRetry: "ui/error-state-no-retry",
  emptyStateMissing: "ui/empty-state-missing",
  offlineNotHandled: "ui/offline-not-handled",
  permissionDeniedNotHandled: "ui/permission-denied-not-handled",
  partialStateMissing: "ui/partial-state-missing",
  // Forms.
  autocompleteMissing: "a11y/autocomplete-missing",
  labelForMismatch: "a11y/label-for-mismatch",
  formDoubleSubmit: "ui/form-double-submit",
  formNoFeedback: "ui/form-no-feedback",
  // Dangerous actions.
  destructiveNoConfirm: "ui/destructive-no-confirm",
  destructiveNoUndo: "ui/destructive-no-undo",
  destructiveStylingMissing: "ui/destructive-styling-missing",
  // Responsive and touch.
  viewportZoomDisabled: "a11y/viewport-zoom-disabled",
  viewportMissing: "a11y/viewport-missing",
  touchTargetSmall: "a11y/touch-target-small",
  safeAreaMissing: "ui/safe-area-missing",
  fixedWidthOverflow: "ui/fixed-width-overflow",
  orientationLocked: "ui/orientation-locked",
  // i18n and RTL.
  hardcodedString: "i18n/hardcoded-string",
  pluralMissing: "i18n/plural-missing",
  hardcodedDateLocale: "i18n/hardcoded-date-locale",
  hardcodedNumberFormat: "i18n/hardcoded-number-format",
  rtlPhysicalProperty: "i18n/rtl-physical-property",
  rtlDirectionMissing: "i18n/rtl-direction-missing",
  textOverflowRisk: "i18n/text-overflow-risk",
  // Semantic pass (copywriting, visual hierarchy, UX flows).
  copyUnclear: "ui/copy-unclear",
  hierarchyWeak: "ui/hierarchy-weak",
  stateFlowGap: "ui/state-flow-gap",
  destructiveFlowRisk: "ui/destructive-flow-risk",
  i18nFlowGap: "ui/i18n-flow-gap",
} as const

export type UiRuleId = (typeof UI_RULE_IDS)[keyof typeof UI_RULE_IDS]

export type UiCategoryId = "accessibility" | "keyboard" | "states" | "forms" | "dangerous" | "responsive" | "i18n" | "semantic"

export type UiFileKind = "markup" | "style" | "document" | "manifest"

export interface UiRule {
  id: string
  version: string
  /** WCAG 2.2 success criterion, or the UX area for a non-WCAG rule. */
  wcag: string
  title: string
  scope: string
  category: UiCategoryId
  /** File kind the rule examines; a check with no such file is `empty`. */
  kind: UiFileKind
  detector: FindingDetector
  blockingEligible?: boolean
}

function rule(
  id: string,
  wcag: string,
  title: string,
  scope: string,
  category: UiCategoryId,
  kind: UiFileKind,
  detector: FindingDetector = "deterministic",
  blockingEligible = false,
): UiRule {
  return {
    id,
    version: UI_RULE_VERSION,
    wcag,
    title,
    scope,
    category,
    kind,
    detector,
    ...(blockingEligible ? { blockingEligible: true } : {}),
  }
}

export const UI_RULES: readonly UiRule[] = [
  // Accessibility.
  rule(UI_RULE_IDS.imgAltMissing, "WCAG 2.2 1.1.1", "image has no text alternative",
    "an <img> without alt, aria-label, aria-labelledby or aria-hidden", "accessibility", "markup", "deterministic", true),
  rule(UI_RULE_IDS.imgAltRedundant, "WCAG 2.2 1.1.1", "alt text repeats the medium instead of the content",
    "an alt value like \"image\", \"photo\", \"icon\" or the file name", "accessibility", "markup"),
  rule(UI_RULE_IDS.formControlLabelMissing, "WCAG 2.2 1.3.1, 4.1.2", "form control has no accessible name",
    "input/select/textarea without label association, aria-label, aria-labelledby or title", "accessibility", "markup", "deterministic", true),
  rule(UI_RULE_IDS.ariaLabelEmpty, "WCAG 2.2 4.1.2", "empty ARIA name on an element",
    "aria-label or aria-labelledby rendered as an empty string", "accessibility", "markup"),
  rule(UI_RULE_IDS.ariaRoleInvalid, "WCAG 2.2 4.1.2", "role is not a valid ARIA role",
    "a literal role attribute outside the ARIA role vocabulary", "accessibility", "markup"),
  rule(UI_RULE_IDS.ariaHiddenFocusable, "WCAG 2.2 4.1.2, 2.4.3", "focusable element hidden from assistive technology",
    "aria-hidden=\"true\" on an element that also has tabindex, href or contentEditable", "accessibility", "markup"),
  rule(UI_RULE_IDS.positiveTabindex, "WCAG 2.2 2.4.3", "positive tabindex overrides the document order",
    "tabIndex/tabindex with a value greater than zero", "keyboard", "markup", "deterministic", true),
  rule(UI_RULE_IDS.headingOrder, "WCAG 2.2 1.3.1", "heading level skips a rank",
    "document-order heading levels that jump by more than one", "accessibility", "markup"),
  rule(UI_RULE_IDS.tableHeaderMissing, "WCAG 2.2 1.3.1", "data table has no header cells",
    "a <table> with <td> cells and no <th>", "accessibility", "markup"),
  rule(UI_RULE_IDS.contrastInsufficient, "WCAG 2.2 1.4.3", "text contrast is below the AA ratio",
    "a foreground/background pair in the same rule with a measured ratio below 4.5:1 (3:1 for large text)", "accessibility", "style", "deterministic", true),
  rule(UI_RULE_IDS.focusOutlineRemoved, "WCAG 2.2 2.4.7", "visible focus indicator is removed",
    "outline: none/0 in a stylesheet or style block without a focus-visible replacement", "accessibility", "style"),
  rule(UI_RULE_IDS.reducedMotionMissing, "WCAG 2.2 2.3.3", "animation has no reduced-motion fallback",
    "@keyframes or animation without prefers-reduced-motion in the same file", "accessibility", "style"),
  rule(UI_RULE_IDS.skipLinkMissing, "WCAG 2.2 2.4.1", "no bypass mechanism for repeated navigation",
    "a page with <main> and navigation but no skip link", "accessibility", "markup"),
  rule(UI_RULE_IDS.iconButtonNoLabel, "WCAG 2.2 4.1.2", "icon-only button has no accessible name",
    "a <button> whose content is only an svg/icon and carries no aria-label, aria-labelledby or title", "accessibility", "markup"),
  rule(UI_RULE_IDS.errorIdentificationMissing, "WCAG 2.2 3.3.1", "validation error is not identified to assistive technology",
    "a visible error message in a form without aria-invalid, aria-describedby or role=\"alert\"", "forms", "markup"),
  // Keyboard.
  rule(UI_RULE_IDS.interactiveNoRole, "WCAG 2.2 2.1.1, 4.1.2", "clickable element is not exposed as a control",
    "a div/span/li with a click handler and no role or tabindex", "keyboard", "markup", "deterministic", true),
  rule(UI_RULE_IDS.clickNoKeyboard, "WCAG 2.2 2.1.1", "click handler has no keyboard equivalent",
    "a clickable non-native element with a role but no key handler", "keyboard", "markup", "deterministic", true),
  rule(UI_RULE_IDS.dialogNoFocusTrap, "WCAG 2.2 2.4.3", "modal does not trap focus",
    "role=dialog/aria-modal/dialog component without a focus trap", "keyboard", "markup"),
  rule(UI_RULE_IDS.dialogNoEscape, "WCAG 2.2 2.1.2", "modal cannot be dismissed with Escape",
    "a dialog component with no Escape/keydown handler", "keyboard", "markup"),
  rule(UI_RULE_IDS.dialogNoFocusReturn, "WCAG 2.2 2.4.3", "focus is not returned after the dialog closes",
    "a dialog close path with no previous-focus capture or restore", "keyboard", "markup"),
  // States.
  rule(UI_RULE_IDS.asyncStateMissing, "UX states", "async data has no loading/error/empty branch",
    "a component that fetches data and renders none of loading, error or empty state", "states", "markup"),
  rule(UI_RULE_IDS.loadingBlankScreen, "UX states", "loading state renders a blank screen",
    "a loading branch that returns null or renders nothing", "states", "markup"),
  rule(UI_RULE_IDS.errorStateNoRetry, "UX states", "error state offers no recovery",
    "an error branch without retry/refetch/reload", "states", "markup"),
  rule(UI_RULE_IDS.emptyStateMissing, "UX states", "empty collection renders no explanation",
    "a rendered list with no length/isEmpty/empty-state branch", "states", "markup"),
  rule(UI_RULE_IDS.offlineNotHandled, "UX states", "offline is not handled",
    "network calls without navigator.onLine or an offline branch", "states", "markup"),
  rule(UI_RULE_IDS.permissionDeniedNotHandled, "UX states", "permission denial has no dedicated state",
    "authorization checks without a denied/forbidden/403 branch", "states", "markup"),
  rule(UI_RULE_IDS.partialStateMissing, "UX states", "partially loaded data has no indicator",
    "pagination/infinite scroll without a loading-more or partial indicator", "states", "markup"),
  // Forms.
  rule(UI_RULE_IDS.autocompleteMissing, "WCAG 2.2 1.3.5", "user-information field has no autocomplete",
    "email/tel/name/password inputs without an autocomplete token", "forms", "markup"),
  rule(UI_RULE_IDS.labelForMismatch, "WCAG 2.2 1.3.1", "label points at an id that does not exist",
    "htmlFor/for with no matching id in the same file", "forms", "markup"),
  rule(UI_RULE_IDS.formDoubleSubmit, "UX forms", "form can be submitted twice",
    "a submit handler with no pending/disabled guard", "forms", "markup"),
  rule(UI_RULE_IDS.formNoFeedback, "UX forms", "form submission has no visible feedback",
    "a submit handler with no success or error state in the component", "forms", "markup"),
  // Dangerous actions.
  rule(UI_RULE_IDS.destructiveNoConfirm, "UX dangerous actions", "destructive action has no confirmation",
    "a delete/remove/destroy handler without a confirmation dialog or confirm()", "dangerous", "markup"),
  rule(UI_RULE_IDS.destructiveNoUndo, "UX dangerous actions", "destructive action cannot be undone",
    "a delete/remove/destroy handler without undo or a recovery toast", "dangerous", "markup"),
  rule(UI_RULE_IDS.destructiveStylingMissing, "UX dangerous actions", "destructive control is styled like a normal one",
    "a destructive button whose variant/class is not danger/destructive/critical", "dangerous", "markup"),
  // Responsive.
  rule(UI_RULE_IDS.viewportZoomDisabled, "WCAG 2.2 1.4.4", "page disables zoom",
    "a viewport meta with user-scalable=no or maximum-scale below 5", "responsive", "document", "deterministic", true),
  rule(UI_RULE_IDS.viewportMissing, "WCAG 2.2 1.4.10", "HTML document has no viewport meta",
    "an HTML document without <meta name=\"viewport\">", "responsive", "document"),
  rule(UI_RULE_IDS.touchTargetSmall, "WCAG 2.2 2.5.8", "touch target is smaller than 24x24 CSS px",
    "a button/link/input rule with a declared width or min-size below 24px", "responsive", "style"),
  rule(UI_RULE_IDS.safeAreaMissing, "UX responsive", "fixed bottom UI ignores safe areas",
    "a fixed bottom bar without env(safe-area-inset-*)", "responsive", "style"),
  rule(UI_RULE_IDS.fixedWidthOverflow, "UX responsive", "layout container has a fixed desktop width",
    "a page/container rule with a fixed width above 480px and no max-width", "responsive", "style"),
  rule(UI_RULE_IDS.orientationLocked, "WCAG 2.2 1.3.4", "application locks the screen orientation",
    "a web manifest that forces portrait or landscape", "responsive", "manifest"),
  // i18n and RTL.
  rule(UI_RULE_IDS.hardcodedString, "UX i18n", "user-facing string is hardcoded",
    "a JSX text node or microcopy attribute not routed through a translation function", "i18n", "markup"),
  rule(UI_RULE_IDS.pluralMissing, "UX i18n", "counted noun has no plural form",
    "a rendered count adjacent to an English plural without a pluralization helper", "i18n", "markup"),
  rule(UI_RULE_IDS.hardcodedDateLocale, "UX i18n", "date formatting hardcodes a locale",
    "toLocaleDateString/toLocaleString/Intl.DateTimeFormat with a literal locale", "i18n", "markup"),
  rule(UI_RULE_IDS.hardcodedNumberFormat, "UX i18n", "number is formatted outside the locale system",
    "toFixed() next to a literal currency symbol in rendered output", "i18n", "markup"),
  rule(UI_RULE_IDS.rtlPhysicalProperty, "UX RTL", "physical direction property breaks RTL",
    "margin/padding/border left-right, left/right insets or text-align left/right without logical properties", "i18n", "style"),
  rule(UI_RULE_IDS.rtlDirectionMissing, "UX RTL", "document has no direction attribute",
    "an <html> element with no dir attribute", "i18n", "markup"),
  rule(UI_RULE_IDS.textOverflowRisk, "UX i18n", "nowrap text has no overflow strategy",
    "white-space: nowrap on a button/nav rule without ellipsis, hidden overflow or a min-width", "i18n", "style"),
  // Semantic pass: the vocabulary, not a pattern.
  rule(UI_RULE_IDS.copyUnclear, "UX copywriting", "copy is unclear, ambiguous or off-tone",
    "labels, errors, empty states and microcopy that a user cannot act on", "semantic", "markup", "semantic"),
  rule(UI_RULE_IDS.hierarchyWeak, "UX visual hierarchy", "visual hierarchy hides the primary action or hurts readability",
    "competing emphasis, unreadable density or inconsistent interaction affordances", "semantic", "markup", "semantic"),
  rule(UI_RULE_IDS.stateFlowGap, "UX flows", "a user flow has no usable state transition",
    "loading/empty/error/offline/permission states that leave the user without a next step", "semantic", "markup", "semantic"),
  rule(UI_RULE_IDS.destructiveFlowRisk, "UX flows", "a dangerous flow lacks confirmation or recovery",
    "irreversible actions with no confirm, undo or clear consequence copy", "semantic", "markup", "semantic"),
  rule(UI_RULE_IDS.i18nFlowGap, "UX i18n", "translated UI breaks in another language or direction",
    "long translations, plurals, dates, numbers and RTL mirroring that the layout cannot absorb", "semantic", "markup", "semantic"),
]

export function uiRule(id: string): UiRule {
  const found = UI_RULES.find((entry) => entry.id === id)
  if (!found) throw new Error(`unknown UI audit rule: ${id}`)
  return found
}

export interface UiSemanticClass {
  id: string
  ruleId: UiRuleId
  description: string
}

/** The only classes the semantic pass may report. */
export const UI_SEMANTIC_CLASSES: readonly UiSemanticClass[] = [
  {
    id: "copy",
    ruleId: UI_RULE_IDS.copyUnclear,
    description: "labels, errors, empty states or microcopy are unclear, ambiguous, jargon-heavy or off-tone",
  },
  {
    id: "hierarchy",
    ruleId: UI_RULE_IDS.hierarchyWeak,
    description: "competing emphasis, unreadable density or inconsistent affordances hide the primary action",
  },
  {
    id: "state-flow",
    ruleId: UI_RULE_IDS.stateFlowGap,
    description: "a loading/empty/error/offline/permission state leaves the user without a next step",
  },
  {
    id: "destructive-flow",
    ruleId: UI_RULE_IDS.destructiveFlowRisk,
    description: "an irreversible action has no confirmation, undo or clear consequence copy",
  },
  {
    id: "i18n-flow",
    ruleId: UI_RULE_IDS.i18nFlowGap,
    description: "long translations, plurals, dates, numbers or RTL mirroring break the layout or the meaning",
  },
]

export function semanticClassOf(id: string): UiSemanticClass | undefined {
  return UI_SEMANTIC_CLASSES.find((entry) => entry.id === id)
}

/**
 * Manual controls. They are organisational or perceptual facts (a screen-reader
 * walkthrough, a real-device touch test) and are `unchecked` until an
 * attestation with a witness, a date and a reference is supplied.
 */
export interface UiManualControl {
  id: string
  title: string
  wcag: string
}

export const UI_MANUAL_CONTROLS: readonly UiManualControl[] = [
  { id: "screen-reader-walkthrough", title: "screen-reader walkthrough (NVDA/VoiceOver) of the primary flows", wcag: "WCAG 2.2 2.4.6, 4.1.2" },
  { id: "keyboard-only-walkthrough", title: "keyboard-only walkthrough of the primary flows", wcag: "WCAG 2.2 2.1.1, 2.4.3" },
  { id: "expert-ux-review", title: "expert UX review of copy, hierarchy and interaction consistency", wcag: "UX" },
  { id: "real-device-touch", title: "touch and orientation check on a real phone and tablet", wcag: "WCAG 2.2 2.5.8, 1.3.4" },
  { id: "zoom-200-visual", title: "visual check at 200% zoom without loss of content or function", wcag: "WCAG 2.2 1.4.4, 1.4.10" },
  { id: "screenshot-review", title: "review of the attached loading/empty/error screenshots", wcag: "UX states" },
]

export interface UiCategory {
  id: UiCategoryId
  title: string
  wcag: string
  checks: readonly string[]
  manual: readonly string[]
}

export const UI_CATEGORIES: readonly UiCategory[] = [
  {
    id: "accessibility",
    title: "Accessibility (WCAG 2.2)",
    wcag: "1.1.1, 1.3.1, 1.4.3, 2.4.1, 2.4.7, 2.3.3, 4.1.2",
    checks: [
      UI_RULE_IDS.imgAltMissing,
      UI_RULE_IDS.imgAltRedundant,
      UI_RULE_IDS.formControlLabelMissing,
      UI_RULE_IDS.ariaLabelEmpty,
      UI_RULE_IDS.ariaRoleInvalid,
      UI_RULE_IDS.ariaHiddenFocusable,
      UI_RULE_IDS.headingOrder,
      UI_RULE_IDS.tableHeaderMissing,
      UI_RULE_IDS.contrastInsufficient,
      UI_RULE_IDS.focusOutlineRemoved,
      UI_RULE_IDS.reducedMotionMissing,
      UI_RULE_IDS.skipLinkMissing,
      UI_RULE_IDS.iconButtonNoLabel,
    ],
    manual: ["screen-reader-walkthrough"],
  },
  {
    id: "keyboard",
    title: "Keyboard and focus",
    wcag: "2.1.1, 2.1.2, 2.4.3",
    checks: [
      UI_RULE_IDS.interactiveNoRole,
      UI_RULE_IDS.clickNoKeyboard,
      UI_RULE_IDS.positiveTabindex,
      UI_RULE_IDS.dialogNoFocusTrap,
      UI_RULE_IDS.dialogNoEscape,
      UI_RULE_IDS.dialogNoFocusReturn,
    ],
    manual: ["keyboard-only-walkthrough"],
  },
  {
    id: "states",
    title: "States",
    wcag: "UX states",
    checks: [
      UI_RULE_IDS.asyncStateMissing,
      UI_RULE_IDS.loadingBlankScreen,
      UI_RULE_IDS.errorStateNoRetry,
      UI_RULE_IDS.emptyStateMissing,
      UI_RULE_IDS.offlineNotHandled,
      UI_RULE_IDS.permissionDeniedNotHandled,
      UI_RULE_IDS.partialStateMissing,
    ],
    manual: ["screenshot-review"],
  },
  {
    id: "forms",
    title: "Forms",
    wcag: "1.3.1, 1.3.5, 3.3.1, UX forms",
    checks: [
      UI_RULE_IDS.autocompleteMissing,
      UI_RULE_IDS.labelForMismatch,
      UI_RULE_IDS.errorIdentificationMissing,
      UI_RULE_IDS.formDoubleSubmit,
      UI_RULE_IDS.formNoFeedback,
    ],
    manual: [],
  },
  {
    id: "dangerous",
    title: "Dangerous actions",
    wcag: "UX dangerous actions",
    checks: [
      UI_RULE_IDS.destructiveNoConfirm,
      UI_RULE_IDS.destructiveNoUndo,
      UI_RULE_IDS.destructiveStylingMissing,
    ],
    manual: [],
  },
  {
    id: "responsive",
    title: "Responsive and touch",
    wcag: "1.3.4, 1.4.4, 1.4.10, 2.5.8, UX responsive",
    checks: [
      UI_RULE_IDS.viewportZoomDisabled,
      UI_RULE_IDS.viewportMissing,
      UI_RULE_IDS.touchTargetSmall,
      UI_RULE_IDS.safeAreaMissing,
      UI_RULE_IDS.fixedWidthOverflow,
      UI_RULE_IDS.orientationLocked,
    ],
    manual: ["real-device-touch", "zoom-200-visual"],
  },
  {
    id: "i18n",
    title: "i18n and RTL",
    wcag: "UX i18n",
    checks: [
      UI_RULE_IDS.hardcodedString,
      UI_RULE_IDS.pluralMissing,
      UI_RULE_IDS.hardcodedDateLocale,
      UI_RULE_IDS.hardcodedNumberFormat,
      UI_RULE_IDS.rtlPhysicalProperty,
      UI_RULE_IDS.rtlDirectionMissing,
      UI_RULE_IDS.textOverflowRisk,
    ],
    manual: [],
  },
  {
    id: "semantic",
    title: "Copywriting and visual hierarchy",
    wcag: "UX",
    checks: [],
    manual: ["expert-ux-review"],
  },
]

export const UI_RULE_DESCRIPTORS: readonly DomainRuleDescriptor[] = UI_RULES.map((entry) => ({
  language: "any",
  id: entry.id,
  version: entry.version,
  scope: entry.scope,
  detector: entry.detector,
  autofixable: false,
  ...(entry.blockingEligible ? { blockingEligible: true } : {}),
}))
