# UI/UX and accessibility audit domain

> Part of the audit contract for v1.27.0. This document is the human-readable
> counterpart of `packages/opencode/src/nocowboy/audit/ui/*` and
> `packages/opencode/test/nocowboy/audit/ui/ui-ux.test.ts`.

**Кратко (RU).** Домен проверяет интерфейс как инженерную поверхность, а не как
«alt у картинок»: доступность WCAG 2.2, клавиатуру и фокус, состояния
loading/empty/error, формы, опасные действия, адаптивность и touch, i18n/RTL.
Детерминированные проверки доказывают лексический факт и несут `file:line`;
семантические утверждения остаются `hypothesis` до верификатора; ручные
контролы (screen reader, реальные устройства, 200% zoom) без аттестации с
witness/date/reference честно показываются как `unchecked`. Домен не заменяет
рендер в браузере: он читает разметку, стили и манифесты.

## Description

The domain maps eight categories onto 52 rules, each attached to a WCAG 2.2
success criterion or an explicitly non-WCAG UX area. It keeps three evidence
levels apart, because a static scan cannot prove a perceptual fact:

| level | what it proves | where it lives |
|---|---|---|
| deterministic | a lexical fact in markup, CSS or a manifest: an `<img>` with no text alternative, a control with no accessible name, a positive tabindex, a measured contrast ratio, a disabled zoom, a physical `margin-left` | `ui/{accessibility,keyboard,states,forms,dangerous,responsive,i18n}.ts`, `ui/contrast.ts` |
| semantic | a judgement the source does not settle: unclear copy, competing hierarchy, a UX flow with no next step, a dangerous flow without recovery | `ui/semantic.ts`, injected model seam |
| manual | an organisational or perceptual fact: a screen-reader walkthrough, a real-device touch test, a 200% zoom check | `ui/catalog.ts` controls; `unchecked` until attested |

Every finding is the shared `AuditFinding` contract: `ruleId`, `ruleVersion`,
`severity`, `confidence`, `detector`, `path`, `line`, `evidence[0]` starting
with `path:line`, and a runnable `repro` (`nocowboy audit full --report`). The
UI findings are **not** merged into the main ratchet stream: a hypothesis must
not move a baseline that gates a merge. They are a separate report section.

## Category map

`UI_CATEGORIES` is the single source of truth; `catalog.test` refuses a category
with neither a check nor a manual control, and resolves every rule against
`coreRegistry()`.

| category | WCAG | rules | manual controls |
|---|---|---|---|
| `accessibility` | 1.1.1, 1.3.1, 1.4.3, 2.4.1, 2.4.7, 2.3.3, 4.1.2 | 13: `a11y/img-alt-missing`, `a11y/img-alt-redundant`, `a11y/form-control-label-missing`, `a11y/aria-label-empty`, `a11y/aria-role-invalid`, `a11y/aria-hidden-focusable`, `a11y/heading-order`, `a11y/table-header-missing`, `a11y/contrast-insufficient`, `a11y/focus-outline-removed`, `a11y/reduced-motion-missing`, `a11y/skip-link-missing`, `a11y/icon-button-no-label` | `screen-reader-walkthrough` |
| `keyboard` | 2.1.1, 2.1.2, 2.4.3 | 6: `a11y/interactive-no-role`, `a11y/click-no-keyboard`, `a11y/positive-tabindex`, `a11y/dialog-no-focus-trap`, `a11y/dialog-no-escape`, `a11y/dialog-no-focus-return` | `keyboard-only-walkthrough` |
| `states` | UX states | 7: `ui/async-state-missing`, `ui/loading-blank-screen`, `ui/error-state-no-retry`, `ui/empty-state-missing`, `ui/offline-not-handled`, `ui/permission-denied-not-handled`, `ui/partial-state-missing` | `screenshot-review` |
| `forms` | 1.3.1, 1.3.5, 3.3.1, UX forms | 5: `a11y/autocomplete-missing`, `a11y/label-for-mismatch`, `a11y/error-identification-missing`, `ui/form-double-submit`, `ui/form-no-feedback` | — |
| `dangerous` | UX dangerous actions | 3: `ui/destructive-no-confirm`, `ui/destructive-no-undo`, `ui/destructive-styling-missing` | — |
| `responsive` | 1.3.4, 1.4.4, 1.4.10, 2.5.8, UX responsive | 6: `a11y/viewport-zoom-disabled`, `a11y/viewport-missing`, `a11y/touch-target-small`, `ui/safe-area-missing`, `ui/fixed-width-overflow`, `ui/orientation-locked` | `real-device-touch`, `zoom-200-visual` |
| `i18n` | UX i18n/RTL | 7: `i18n/hardcoded-string`, `i18n/plural-missing`, `i18n/hardcoded-date-locale`, `i18n/hardcoded-number-format`, `i18n/rtl-physical-property`, `i18n/rtl-direction-missing`, `i18n/text-overflow-risk` | — |
| `semantic` | UX | 5 (semantic pass only; no deterministic check): `ui/copy-unclear`, `ui/hierarchy-weak`, `ui/state-flow-gap`, `ui/destructive-flow-risk`, `ui/i18n-flow-gap` | `expert-ux-review` |

`blockingEligible` is set on exactly seven rules, each a literal fact that the
domain's clean corpus keeps silent (`ui-ux.test.ts` "clean corpus"):

| rule | why the pattern is proof on its own | blocking |
|---|---|---|
| `a11y/img-alt-missing` | `alt`/`aria-label`/`aria-labelledby`/`aria-hidden` are absent in the tag text, and a spread suppresses the claim | yes |
| `a11y/form-control-label-missing` | no `<label for>`, wrapping label, `aria-label`, `aria-labelledby` or `title` | yes |
| `a11y/positive-tabindex` | `tabindex > 0` reorders focus by definition | yes |
| `a11y/contrast-insufficient` | both colours are literal in the same rule and the ratio is measured | yes |
| `a11y/interactive-no-role` | a `div/span/li/td` with a click handler and no role or tabindex | yes |
| `a11y/click-no-keyboard` | a clickable non-native element with a role but no key handler | yes |
| `a11y/viewport-zoom-disabled` | `user-scalable=no` or `maximum-scale < 5` in the viewport meta | yes |

`blocking` here is a **domain** posture proven against this domain's clean
corpus. Promotion into the shared merge gate is a separate precision-policy
decision; no `precision/policy.ts` entry was added, so the shared gate posture
is unchanged. Everything else is a hypothesis: an attribute may come from a
parent, a wrapper or a runtime value.

## Detectors

* **Markup** (`tsx`, `jsx`, `vue`, `svelte`, `astro`, `html`, `htm`) is read by a
  tag scanner that walks a tag to its real `>` while tracking quotes and `{}`
  expressions, so `onClick={() => a > b}` does not truncate it. `parseAttributes`
  reads `name="value"` and `name={expression}` and reports a spread, which
  suppresses "missing attribute" claims.
* **Comments are masked before every lexical read.** `maskComments` replaces
  each character of a comment region with a space, keeping the source length and
  its newlines, so `lineOf` and column arithmetic on the masked text still name
  the real line of the original file. Two dialects are recognised: HTML
  `<!-- ... -->`, and block comments `/* ... */` — which is the CSS comment and,
  in a TSX/Svelte/Astro file, the JSX comment expression `{/* ... */}` (the
  spaced `{ /* ... */ }` form included). Neither nests: the first terminator
  closes the region. All readers receive the masked source through the same
  per-kind filter (`markup()`, `style()`/`styles()`, `documents()`), so
  `findTags`, `findAll` and the declaration-block regex cannot match inside a
  comment — a commented-out `<input tabindex="5">` or a commented-out
  `color`/`background-color` pair produces no `confirmed` finding. A
  **block-start** match that begins inside a blanked region is anchored on the
  first content character (`contentOffset`), so a finding after a multi-line
  comment still reports the rule's own line. An **unterminated** comment masks
  the rest of the file (that is what a renderer discards) and the file is
  reported as an `unchecked` zone — `comment:<path>` with the opening line — so
  nothing after it is read as clean.
* **Styles** (`css`, `scss`, `sass`, `less`) are read as declaration blocks;
  contrast is computed from literal colour pairs only (`hex`, `rgb()`, named
  colours); `var(--x)`, `rgba()` with alpha below 1 and inherited colours return
  `undefined`, which means "not provable here", not "clean".
* **Manifests** (`*.webmanifest`, `manifest.json`) are checked for a locked
  orientation.
* **States, forms and dangerous actions** look for a call site (`fetch`,
  `useQuery`, `axios`, …) and then for the missing branch (loading/error/empty,
  retry, confirm, undo), which is why they are hypotheses.
* **i18n/RTL** flags literal copy outside a translation function, English plural
  forms next to a count, literal locales in `toLocale*`/`Intl`, physical
  direction properties, a missing `dir`, and `white-space: nowrap` without an
  overflow strategy.

## Semantic pass

The model is **injected** at `UiSemanticAgent`; tests supply a deterministic
fake. Claims go through the shared `validateSemanticClaim` trust boundary: a
claim without a repository `file:line`, evidence and a repro is rejected, and
every accepted claim is `confidence: "hypothesis"`. A claim may name only the
five classes in `UI_SEMANTIC_CLASSES` (`copy`, `hierarchy`, `state-flow`,
`destructive-flow`, `i18n-flow`). An empty zone, a failed call and an invalid
payload are reported as `unchecked` with a reason — never as `clean`.

`renderUiSemanticSection()` is injected into the shared semantic prompt
(`semantic/prompt.ts`), so a language-pass agent sees the UX focus areas. The
UI result section itself stays `unchecked` unless an embedding injects
`uiSemanticAgent` into `runAuditWorkflow` — see *Honest limitations*.

## Screenshots

`docs/audit/ui-screenshots/` is the convention: `<state>.png`,
`<state>-<screen>.png` or `<state>_<screen>.png` for `loading`, `empty` and
`error`. An artifact counts only when the file exists; a missing or unreadable
artifact is `[unchecked]` with the reason and the missing paths. The pass never
captures screenshots itself.

## Manual controls and attestation

Six controls are `unchecked` without an attestation containing a non-empty
`witness`, a real past `YYYY-MM-DD` date and a non-empty `reference`:

`screen-reader-walkthrough`, `keyboard-only-walkthrough`, `expert-ux-review`,
`real-device-touch`, `zoom-200-visual`, `screenshot-review`.

Attestations are validated at the trust boundary (`parseUiAttestations` for an
already-parsed value, `parseUiAttestationText` for JSON text). An unknown id, a
duplicate, a missing field, a malformed or impossible date, and a future date
are rejected and listed as *rejected attestations* — never counted as evidence.
A malformed file makes `nocowboy audit full` exit 1 rather than quietly dropping
the control.

```
nocowboy audit full --report --ui-attestations ui-attestations.json
nocowboy audit release-report --ui-attestations ui-attestations.json
```

```json
[
  { "controlId": "screen-reader-walkthrough", "witness": "QA", "date": "2026-11-01", "reference": "run #7" }
]
```

## Report section

`renderUiSection` emits `## UI/UX and accessibility (WCAG 2.2)` into the
full/release report (`release-report.ts`), split by construction:

- a category table with `status`, check/manual counts and findings;
- `### Deterministic findings (proof in source or styles)` — `path:line`,
  rule, confidence and WCAG criterion; the empty case says "This is not a clean
  UI: see the unchecked zones", it never reads as a pass;
- `### Semantic findings (hypothesis until verified)` — accepted claims,
  rejected claims with every problem, or the explicit `not run`/`unchecked`
  reason;
- `### State screenshots (loading / empty / error)` — `attached` with the
  artifact paths, or `[unchecked]` with the reason;
- `### Requires attestation (manual, never auto-clean)` — `[checked]` with
  `witness / date / reference`, or `[unchecked]` with the reason, plus the
  rejected attestations;
- `### Unchecked zones` — every rule that had no file of its kind (`empty`) and
  every rule/control/screenshot that did not run, each with a reason;
- a `Blocking` line naming the rules that are clean-corpus proven.

`renderUiSection(undefined)` (the pass did not run) prints `Not run: …` — a
missing section can never be read as a pass.

## Wiring

The domain is not a parallel universe; it is reachable from the real audit:

| point | change |
|---|---|
| `audit/catalog` → registry | `UI_RULE_DESCRIPTORS` appended to `CORE_RULES` in `registry.ts` (metadata only, no detector import, no cycle) |
| `runAuditWorkflow` | `ui`, `uiAttestations`, `uiScreenshots`, `uiSemanticAgent` options; `workflow.ui` in the result (off by default like `legal`) |
| `audit full` | `ui: true` on an unfiltered run; `--ui-attestations` parsed and applied |
| `full-report.ts` | `ui: true`, `uiAttestations` option → `runFullAuditReport` artifact |
| `release-report.ts` | `ui: true`, `uiAttestations` option → release artifact |
| semantic prompt | `renderUiSemanticSection()` inserted after the legal focus section; `SEMANTIC_PROMPT_SECTIONS.ui` registered |
| findings stream | findings stay in the domain section, **not** in `workflow.findings` (asserted by the workflow test) |

## Tests

`packages/opencode/test/nocowboy/audit/ui/ui-ux.test.ts` — 76 tests, 18 suites:

| suite | what it proves |
|---|---|
| `catalog` | every category names a check or manual control; every rule resolves in `coreRegistry()`; descriptors match the catalog; semantic classes map to semantic rules; blocking rules are deterministic and WCAG-cited |
| `tag scanner` | quotes inside attributes, a `{}` expression containing `>`, self-closing and multi-line tags, an unclosed tag at EOF, HTML and block comments (CSS/JSX, including a spaced `{ /* … */ }`), nested-comment semantics, an unterminated comment (`findTags` stops, `unterminatedComment` reports, the file becomes an `unchecked` zone), commented-out markup produces no finding, and the `names` allow-list ignores a generic type parameter |
| `comment masking` | the two reproduced false positives (commented CSS → no `contrast-insufficient`; commented `<input tabindex="5">` → no `positive-tabindex`), positive controls on the live equivalents, tag-level regex readers (`scanHardcodedStrings`), states/forms/responsive markers inside comments, length and newline preservation, a finding after a multi-line comment block keeping its real line (CSS and markup), and an unterminated CSS comment named as a `comment:<path>` unchecked zone |
| `clean corpus` | nine clean cases (component, states, dialog, stylesheet, HTML document, manifest, and three commented-out corpora: HTML markup, a TSX component and a stylesheet) produce **zero** findings |
| `accessibility detectors` | missing vs redundant alt, spread suppression, labelled vs unlabelled controls, ARIA name/role/focusability, heading rank/table header/skip link, icon-only buttons, focus/motion/contrast/touch/safe-area/fixed-width |
| `contrast math` | 21:1 and 1:1 ratios; `rgb()`; `rgba()` alpha and `var()` are `undefined` (not a pass) |
| `keyboard detectors` | clickable container without role/key handler; dialog without trap/Escape/focus return |
| `state detectors` | async data without states, blank loading, error without retry, permission and partial states |
| `form detectors` | autocomplete, label target, error association, double submit |
| `dangerous-action detectors` | delete without confirm/undo/destructive styling; a confirmation dialog is clean |
| `responsive detectors` | disabled zoom, missing viewport, locked orientation, and the zoom finding anchored on the viewport `content` declaration line (not the first `name=` in the file) |
| `i18n and RTL detectors` | hardcoded copy/plurals/dates/numbers; physical properties and nowrap; missing `dir` |
| `state screenshots` | missing artifacts are `unchecked` with a reason; an existing file is `attached`; a listed-but-missing file is `unchecked`; discovery reads the conventional directory |
| `scanner coverage` | a kind with no file is `empty`/`unchecked` with a reason; one finding per rule/file with a stable id; attestations flip controls and reject malformed payloads; every finding is contract-valid with `path:line` evidence |
| `semantic pass` | a valid claim becomes a hypothesis in its class; missing evidence/unknown class rejected; empty zone/failed agent/invalid payload are `unchecked`; the prompt names every class |
| `report section` | headings, evidence, screenshot state, manual controls, blocking line, `not run`, semantic status/rejections |
| `project walk and workflow` | `runUiAudit` reads the tree and screenshot artifacts; a full workflow run carries `workflow.ui` and keeps UI findings out of `workflow.findings` |
| `CLI and full report wiring` | `--ui-attestations` reaches the written artifact (`[checked]` + `witness / date / reference`); an impossible date exits 1 with `future` |

`test/nocowboy/audit/release-report.test.ts` additionally renders a workflow
carrying `ui` into the release artifact.

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| A11y violations are caught (alt/aria/labels/contrast/focus/keyboard) | `accessibility detectors`, `keyboard detectors` and `contrast math` suites assert exact rule sets on defect snippets and silence on clean ones; `blocking` names the seven literal-fact rules. |
| Loading/empty/error screenshots attached; touch targets and zoom checked | `state screenshots` (attached vs `unchecked` with reason), `responsive detectors` (zoom disabled, missing viewport, locked orientation), `accessibility detectors` (touch target below 24px). |
| i18n/RTL and dangerous actions covered | `i18n and RTL detectors`, `dangerous-action detectors`. |
| Clean corpus without FP; report has a UI/UX section | `clean corpus` (9 cases, zero findings, including three commented-out corpora); `report section` + `release-report.test.ts` render `## UI/UX and accessibility (WCAG 2.2)`; `CLI and full report wiring` writes the artifact end to end. |

## Honest limitations

* **No rendering.** The domain reads source text. It never starts a browser, so
  computed styles, cascade, inherited colours, responsive layout at a real
  width and the actual DOM are out of reach. A declared `width: 16px` can be
  overridden; a `var(--x)` colour is `unchecked`, not clean.
* **Zoom, touch and screen reader are not automated.** The viewport meta is
  checked; the 200% zoom experience, real-device touch and a screen-reader
  walkthrough are manual controls and stay `unchecked` without an attestation.
* **Screenshots are attached, never captured.** The pass discovers and reports
  artifacts; producing them needs a running app and is not part of this domain.
* **Semantic UI results are `unchecked` in production today.** The seam
  (`uiSemanticAgent`) and the prompt section exist and are tested with a fake;
  the shared semantic agent is wired for the language pass, not for the UI
  pass, so a `nocowboy audit full` run reports the semantic category as
  `unchecked` with the reason "semantic pass not run: no model agent was
  injected". That is the honest state, not a clean one.
* **Static detectors are heuristics on text.** A component that receives the
  missing attribute from a parent, a design-system wrapper or a runtime value is
  reported as `hypothesis` (never `confirmed`), and a spread suppresses the
  claim. The rules are tuned against the clean corpus in the test file, which is
  small by design; a new pattern that trips a rule needs a corpus case first.
* **Comment masking is lexical.** A comment marker inside a string literal
  (`const s = "{/* … */}"`) or a `/*` inside a regex literal or a URL opens a
  span the scanner believes; the code after it is masked. The failure direction
  is a false negative, and it is visible: the affected rules report
  `empty`/`unchecked` (an unterminated span names the file) rather than a clean
  pass. Masking also cannot tell a comment from a marker inside a template
  literal.
* **No design-system consistency rule.** "Same interaction looks the same"
  needs the rendered component tree and a design token source; it is covered
  only by `expert-ux-review` (manual) and the semantic `hierarchy` class.
* **The shared audit gate is unchanged.** No UI rule is in
  `precision/policy.ts`; the seven blocking-eligible rules are a domain posture
  proven on the clean corpus, not a repository merge barrier.

## Files

```
packages/opencode/src/nocowboy/audit/ui/
  index.ts            public surface of the domain
  catalog.ts          52 rules, 8 categories, 6 manual controls, descriptors
  text.ts             tag/attribute/declaration primitives, comment spans and masking
  contrast.ts         colour parsing, relative luminance, ratio, large text
  accessibility.ts    alt, labels, ARIA, headings, tables, skip link, contrast, focus, motion
  keyboard.ts         non-native clickables, tabindex, dialog trap/Escape/return
  states.ts           loading/empty/error/offline/permission/partial
  forms.ts            autocomplete, label target, error association, submit guards
  dangerous.ts        confirm, undo, destructive styling
  responsive.ts       viewport, zoom, touch targets, safe areas, fixed width, orientation
  i18n.ts             hardcoded copy, plurals, dates, numbers, RTL, overflow
  screenshots.ts      state screenshot discovery and status
  semantic.ts         injected model seam, claim validation, prompt section
  scanner.ts          runner, coverage, attestations, unchecked zones
  report.ts           the report section
  findings.ts         finding factory (severity/confidence/WCAG prefix)
```

## Verify

```
cd packages/opencode && bun test test/nocowboy/audit/ui/ui-ux.test.ts
cd packages/opencode && bun run typecheck
bun run scripts/quality-ratchet.ts
```
