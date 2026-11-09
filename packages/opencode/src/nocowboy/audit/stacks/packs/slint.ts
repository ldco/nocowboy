/**
 * Slint StackPack.
 *
 * Slint splits an application between a declarative `.slint` DSL and Rust glue,
 * and that split creates three defects a Rust-only rule set cannot see: the
 * crate can ship without a licence decision (Slint is GPL or commercial for a
 * proprietary product, royalty-free only under its own terms), a `TouchArea`
 * that behaves as a button but declares no accessible role, and a Rust callback
 * — `on_*`, invoked on the UI thread — that blocks the event loop.
 *
 * The licence rule reads `Cargo.toml` and therefore declares a manifest input,
 * so the run actually hands it the manifest instead of assuming it read it.
 */

import { blockBodies, lineText, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInBlocks, isRustSource } from "./shared"

const VERSION = "1.0.0"
const SOURCE =
  "Slint documentation: licensing (GPL/commercial/royalty-free), accessibility properties, UI-thread callbacks"

const SLINT_FILE = /\.slint$/
const CARGO_MANIFEST = /(?:^|\/)Cargo\.toml$/
const SLINT_DEPENDENCY = /^"?slint(?:[-_]\w+)*"?\s*(?:\.workspace\s*)?=/
const LICENSE_KEY = /^(?:license|license-file)\s*=/
const TOUCH_AREA = /\bTouchArea\s*\{/
const CALLBACK = /\.on_\w+\s*\([^{};]*\{/

function isSlint(path: string): boolean {
  return SLINT_FILE.test(path)
}

function isCargoManifest(path: string): boolean {
  return CARGO_MANIFEST.test(path)
}

interface TableLine {
  line: number
  text: string
}

/** `[dependencies]`, `[build-dependencies]` and their target-specific variants. */
function shipsSection(section: string): boolean {
  return section === "dependencies" || section === "build-dependencies" || /^target\..*\.(?:build-)?dependencies$/.test(section)
}

function licenseUndeclared(source: string): StackRuleMatch[] {
  const lines = source.split(/\r?\n/)
  let section = ""
  let inPackage = false
  let hasPackage = false
  let hasLicense = false
  const dependencies: TableLine[] = []
  lines.forEach((raw, index) => {
    const trimmed = raw.trim()
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      section = trimmed.slice(1, -1).trim()
      inPackage = section === "package"
      if (inPackage) hasPackage = true
      return
    }
    if (inPackage && LICENSE_KEY.test(trimmed)) hasLicense = true
    if (shipsSection(section) && SLINT_DEPENDENCY.test(trimmed)) {
      dependencies.push({ line: index + 1, text: trimmed })
    }
  })
  if (!hasPackage || hasLicense || dependencies.length === 0) return []
  return dependencies.map((entry) => ({ line: entry.line, evidence: entry.text }))
}

function touchAreaWithoutRole(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const block of blockBodies(source, TOUCH_AREA)) {
    if (!/\bclicked\s*=>/.test(block.body)) continue
    if (/\baccessible-role\s*:/.test(block.body)) continue
    matches.push({ line: block.line, evidence: lineText(source, block.start) })
  }
  return matches
}

function blockingCallback(source: string): StackRuleMatch[] {
  if (!/\bslint::/.test(source)) return []
  return blockingInBlocks(source, CALLBACK)
}

const SLINT_UI = [
  "export component MainWindow inherits Window {",
  "    in-out property <string> status;",
  "    VerticalLayout {",
  "        Text { text: root.status; }",
]

const RULES: StackRule[] = [
  {
    id: "license-undeclared",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "slint crate manifest license",
    message: "The crate depends on Slint but declares no licence",
    match: whenPath(isCargoManifest, (file) => licenseUndeclared(file.source)),
    inputs: ["manifest"],
    examples: {
      path: "Cargo.toml",
      bad: ['[package]', 'name = "ui"', 'version = "0.1.0"', "", "[dependencies]", 'slint = "1.8"', ""].join("\n"),
      good: ['[package]', 'name = "ui"', 'version = "0.1.0"', 'license = "GPL-3.0-only"', "", "[dependencies]", 'slint = "1.8"', ""].join("\n"),
    },
    rationale:
      "Slint is not public-domain software: a proprietary build needs a commercial licence, an open build needs GPL-3.0, and the royalty-free exception has its own conditions. A crate that depends on Slint without stating a licence has made that decision implicitly and cannot be redistributed knowingly.",
    fix: "State the chosen Slint licence (`license = \"GPL-3.0-only\"`, or a commercial agreement recorded in the manifest) and check the distribution model against the Slint licence terms.",
    source: SOURCE,
  },
  {
    id: "touch-area-no-accessible-role",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "slint `TouchArea` components",
    message: "A `TouchArea` with a `clicked` handler declares no accessible role",
    match: whenPath(isSlint, (file) => touchAreaWithoutRole(file.source)),
    examples: {
      path: "ui/main.slint",
      bad: [...SLINT_UI, "        TouchArea {", "            clicked => { root.status = \"clicked\"; }", "        }", "    }", "}", ""].join("\n"),
      good: [...SLINT_UI, "        TouchArea {", "            accessible-role: button;", "            clicked => { root.status = \"clicked\"; }", "        }", "    }", "}", ""].join("\n"),
    },
    rationale:
      "A `TouchArea` is a pointer target with no semantics; without `accessible-role` a screen reader announces nothing and the element has no place in the accessibility tree.",
    fix: "Declare `accessible-role: button;` (and `accessible-label` where the text is not adjacent), or use a built-in control that already declares its role.",
    source: SOURCE,
  },
  {
    id: "callback-blocking",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "slint Rust callbacks",
    message: "A Slint callback runs a blocking call on the UI thread",
    match: whenPath(isRustSource, (file) => blockingCallback(file.source)),
    examples: {
      path: "src/main.rs",
      bad: ["fn main() -> Result<(), slint::PlatformError> {", "    let ui = MainWindow::new()?;", "    ui.on_save(move || {", "        let body = std::fs::read_to_string(\"state.json\").unwrap_or_default();", "        println!(\"{body}\");", "    });", "    ui.run()", "}", ""].join("\n"),
      good: ["fn main() -> Result<(), slint::PlatformError> {", "    let ui = MainWindow::new()?;", "    let handle = std::thread::spawn(load_state);", "    ui.on_save(move || {", "        let _ = handle.thread().unpark();", "    });", "    ui.run()", "}", ""].join("\n"),
    },
    rationale:
      "Slint invokes `on_*` callbacks on the UI thread between frames; a filesystem read or sleep there stops the event loop, so the window stops responding for the duration of the call.",
    fix: "Hand the work to a worker thread and let it report back through `invoke_from_event_loop`; keep the callback itself to state changes.",
    source: SOURCE,
  },
]

export const SLINT_PACK: StackPack = {
  id: "slint",
  title: "Slint",
  language: "rust",
  frameworks: ["slint"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["slint"],
    configFiles: [],
    conventions: ["(?:^|/)[^/]+\\.slint$"],
  },
  rules: RULES,
  semantic: {
    focus: [
      "`.slint` DSL: property bindings instead of imperative assignments, models and `for` repetition",
      "Rust glue: callbacks and models crossing the DSL boundary, `invoke_from_event_loop` for worker results",
      "licensing: GPL-3.0, commercial or the royalty-free exception — the choice is recorded, never assumed",
      "styling and accessibility: `accessible-role`, `accessible-label`, theme and high-DPI layout",
      "MCU/embedded: `software-renderer` and memory budget when the target is not a desktop",
    ],
    idioms: [
      "`clicked => { ... }` runs in the DSL; Rust `on_*` callbacks run on the UI thread",
      "`accessible-role: button;` is what puts a custom `TouchArea` in the accessibility tree",
      "`slint::spawn_local` and `invoke_from_event_loop` are how background work returns to the UI",
    ],
    contextRecipe: [
      "the `.slint` files that define the windows and components",
      "`src/main.rs` and the Rust callbacks registered on the UI",
      "`Cargo.toml` for the Slint version and the declared licence",
    ],
  },
  corpus: {
    clean: [
      {
        id: "labelled-touch-area-clean",
        files: [
          {
            path: "Cargo.toml",
            source: ['[package]', 'name = "ui"', 'version = "0.1.0"', 'license = "GPL-3.0-only"', "", "[dependencies]", 'slint = "1.8"', ""].join("\n"),
          },
          {
            path: "ui/main.slint",
            source: [...SLINT_UI, "        TouchArea {", "            accessible-role: button;", "            clicked => { root.status = \"clicked\"; }", "        }", "    }", "}", ""].join("\n"),
          },
          {
            path: "src/main.rs",
            source: ["fn main() -> Result<(), slint::PlatformError> {", "    let ui = MainWindow::new()?;", "    ui.on_save(move || {", "        println!(\"saved\");", "    });", "    ui.run()", "}", ""].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "license-undeclared",
        files: [
          {
            path: "Cargo.toml",
            source: ['[package]', 'name = "ui"', 'version = "0.1.0"', "", "[dependencies]", 'slint = "1.8"', ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "license-undeclared", path: "Cargo.toml" }],
      },
      {
        id: "touch-area-no-accessible-role",
        files: [
          {
            path: "ui/main.slint",
            source: [...SLINT_UI, "        TouchArea {", "            clicked => { root.status = \"clicked\"; }", "        }", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "touch-area-no-accessible-role", path: "ui/main.slint" }],
      },
      {
        id: "callback-blocking",
        files: [
          {
            path: "src/main.rs",
            source: ["fn main() -> Result<(), slint::PlatformError> {", "    let ui = MainWindow::new()?;", "    ui.on_save(move || {", "        let body = std::fs::read_to_string(\"state.json\").unwrap_or_default();", "        println!(\"{body}\");", "    });", "    ui.run()", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "callback-blocking", path: "src/main.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
