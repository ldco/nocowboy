/**
 * egui / eframe StackPack.
 *
 * egui is an immediate-mode library: `App::update` runs on the platform's UI
 * thread for every frame, so a blocking call there stops the frame loop instead
 * of stalling a task. The other three defects are specific to how immediate
 * mode reaches the user: a forced scale factor defeats OS DPI handling, a
 * control with an empty label is silent to accesskit, and a background thread
 * that never asks for a repaint leaves its result invisible until the user
 * happens to move the pointer.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInBlocks, isRustSource } from "./shared"

const VERSION = "1.0.0"
const SOURCE =
  "egui/eframe documentation and accesskit guidance: App::update, ViewportBuilder, widget labels, request_repaint"

const UPDATE = /fn\s+update\s*\([^{};]*\)\s*\{/
const SCALE_OVERRIDE = /\.with_scale_factor_override\s*\(\s*1(?:\.0+)?\s*\)/g
const EMPTY_LABEL =
  /\.button\s*\(\s*""\s*\)|\bButton::new\s*\(\s*""\s*\)|\bButton::new\s*\(\s*(?:String::new|String::default)\s*\(\s*\)\s*\)/g
const THREAD_SPAWN = /\bstd::thread::spawn\s*\(/g

function isEguiApp(source: string): boolean {
  return /\beframe::App\b|\begui::Context\b/.test(source)
}

function blockingUiThread(source: string): StackRuleMatch[] {
  if (!isEguiApp(source)) return []
  return blockingInBlocks(source, UPDATE)
}

function forcedScaleFactor(source: string): StackRuleMatch[] {
  if (!isEguiApp(source) && !/\bViewportBuilder\b/.test(source)) return []
  return sourceMatches(source, SCALE_OVERRIDE)
}

function emptyLabelButton(source: string): StackRuleMatch[] {
  if (!isEguiApp(source) && !/\begui::/.test(source)) return []
  return sourceMatches(source, EMPTY_LABEL)
}

function threadWithoutRepaint(source: string): StackRuleMatch[] {
  if (!/\bimpl\s+eframe::App\b/.test(source)) return []
  if (/request_repaint/.test(source)) return []
  return sourceMatches(source, THREAD_SPAWN)
}

const UI_FILE = [
  "use eframe::egui;",
  "",
  "pub struct App {",
  "    rows: Vec<String>,",
  "}",
  "",
]

const APPLY_FIXTURES = ["impl eframe::App for App {", "    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {"].join("\n")

const RULES: StackRule[] = [
  {
    id: "blocking-ui-thread",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "egui/eframe update and event handlers",
    message: "`App::update` performs a blocking call on the UI thread",
    match: whenPath(isRustSource, (file) => blockingUiThread(file.source)),
    examples: {
      path: "src/app.rs",
      bad: [...UI_FILE, APPLY_FIXTURES, "        let data = std::fs::read_to_string(\"state.json\").unwrap_or_default();", "        self.rows = data.lines().map(str::to_owned).collect();", "    }", "}", ""].join("\n"),
      good: [...UI_FILE, APPLY_FIXTURES, "        if let Ok(data) = self.state.try_recv() {", "            self.rows = data;", "        }", "        ctx.request_repaint();", "    }", "}", ""].join("\n"),
    },
    rationale:
      "`update` is the frame callback; a filesystem read or a sleep inside it blocks repainting, so the window freezes and the OS may mark the app unresponsive.",
    fix: "Move the I/O to a worker thread or `spawn_blocking`, deliver the result over a channel and call `ctx.request_repaint()` when it arrives.",
    source: SOURCE,
  },
  {
    id: "scale-factor-override",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "egui viewport scale factor",
    message: "The viewport forces a 1.0 scale factor, so the UI ignores the OS DPI setting",
    match: whenPath(isRustSource, (file) => forcedScaleFactor(file.source)),
    examples: {
      path: "src/main.rs",
      bad: ["fn main() -> eframe::Result<()> {", "    let options = eframe::NativeOptions {", "        viewport: egui::ViewportBuilder::default().with_scale_factor_override(1.0),", "        ..Default::default()", "    };", "    eframe::run_native(\"app\", options, Box::new(|_cc| Ok(Box::new(App::default()))))", "}", ""].join("\n"),
      good: ["fn main() -> eframe::Result<()> {", "    let options = eframe::NativeOptions {", "        viewport: egui::ViewportBuilder::default().with_inner_size(egui::vec2(1024.0, 768.0)),", "        ..Default::default()", "    };", "    eframe::run_native(\"app\", options, Box::new(|_cc| Ok(Box::new(App::default()))))", "}", ""].join("\n"),
    },
    rationale:
      "egui derives pixels-per-point from the window's scale factor; overriding it with 1.0 renders text and hit targets at physical size, which is unreadable on a HiDPI display and blurry under fractional scaling.",
    fix: "Drop the override and size the window in points (`with_inner_size`); egui then tracks the monitor scale factor.",
    source: SOURCE,
  },
  {
    id: "button-empty-label",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "egui interactive widget labels",
    message: "A button is created with an empty label and has no accessible name",
    match: whenPath(isRustSource, (file) => emptyLabelButton(file.source)),
    examples: {
      path: "src/toolbar.rs",
      bad: ["pub fn toolbar(ui: &mut egui::Ui) {", "    if ui.button(\"\").clicked() {", "        save();", "    }", "}", ""].join("\n"),
      good: ["pub fn toolbar(ui: &mut egui::Ui) {", "    if ui.button(\"Save\").clicked() {", "        save();", "    }", "}", ""].join("\n"),
    },
    rationale:
      "accesskit derives a widget's accessible name from its text; an empty label leaves a focusable button that a screen reader announces as an unnamed control.",
    fix: "Give the button a text label (or `egui::Button::image_and_text`) so it has an accessible name.",
    source: SOURCE,
  },
  {
    id: "thread-without-repaint",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "egui background work and repaint",
    message: "The app spawns a worker thread but never requests a repaint",
    match: whenPath(isRustSource, (file) => threadWithoutRepaint(file.source)),
    examples: {
      path: "src/app.rs",
      bad: [...UI_FILE, APPLY_FIXTURES, "        let sender = self.sender.clone();", "        std::thread::spawn(move || {", "            let _ = sender.send(load_rows());", "        });", "    }", "}", ""].join("\n"),
      good: [...UI_FILE, APPLY_FIXTURES, "        let sender = self.sender.clone();", "        let ctx = ctx.clone();", "        std::thread::spawn(move || {", "            let _ = sender.send(load_rows());", "            ctx.request_repaint();", "        });", "    }", "}", ""].join("\n"),
    },
    rationale:
      "egui redraws on input events, not on a timer; a worker result that arrives without `request_repaint()` stays invisible until the user happens to interact with the window.",
    fix: "Call `ctx.request_repaint()` (or `request_repaint_after`) from the worker once it has a result to show.",
    source: SOURCE,
  },
]

export const EGUI_PACK: StackPack = {
  id: "egui",
  title: "egui / eframe",
  language: "rust",
  frameworks: ["egui", "eframe"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["egui", "eframe"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "immediate-mode state kept in the `App` struct, not rebuilt per frame; persistence via `eframe::Storage`",
      "frame cost: work done in `update` every frame, texture churn and unnecessary repaints",
      "accessibility: accesskit labels and roles for icon-only controls, focus order, keyboard reachability",
      "platform: high-DPI scale factor, font fallback for Cyrillic/CJK, IME composition, native dialogs, WASM target",
    ],
    idioms: [
      "`impl eframe::App` is the frame callback; it runs on the UI thread",
      "`ctx.request_repaint()` is how background work wakes the loop",
      "`ui.button(\"text\")` is the labelled control; `egui::Button::image` needs an explicit accessible name",
    ],
    contextRecipe: [
      "`src/app.rs` (or the `eframe::App` implementation) and its `update` method",
      "the window/viewport setup in `main.rs`",
      "background threads, channels and their repaint calls",
    ],
  },
  corpus: {
    clean: [
      {
        id: "labelled-update-clean",
        files: [
          {
            path: "src/app.rs",
            source: [
              "use eframe::egui;",
              "",
              "pub struct App {",
              "    rows: Vec<String>,",
              "    rx: std::sync::mpsc::Receiver<Vec<String>>,",
              "}",
              "",
              "impl eframe::App for App {",
              "    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {",
              "        if let Ok(rows) = self.rx.try_recv() {",
              "            self.rows = rows;",
              "        }",
              "        egui::CentralPanel::default().show(ctx, |ui| {",
              "            if ui.button(\"Reload\").clicked() {",
              "                ctx.request_repaint();",
              "            }",
              "        });",
              "    }",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "blocking-ui-thread",
        files: [
          {
            path: "src/app.rs",
            source: [...UI_FILE, APPLY_FIXTURES, "        let data = std::fs::read_to_string(\"state.json\").unwrap_or_default();", "        self.rows = data.lines().map(str::to_owned).collect();", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-ui-thread", path: "src/app.rs" }],
      },
      {
        id: "scale-factor-override",
        files: [
          {
            path: "src/main.rs",
            source: ["fn main() -> eframe::Result<()> {", "    let options = eframe::NativeOptions {", "        viewport: egui::ViewportBuilder::default().with_scale_factor_override(1.0),", "        ..Default::default()", "    };", "    eframe::run_native(\"app\", options, Box::new(|_cc| Ok(Box::new(App::default()))))", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "scale-factor-override", path: "src/main.rs" }],
      },
      {
        id: "button-empty-label",
        files: [
          {
            path: "src/toolbar.rs",
            source: ["pub fn toolbar(ui: &mut egui::Ui) {", "    if ui.button(\"\").clicked() {", "        save();", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "button-empty-label", path: "src/toolbar.rs" }],
      },
      {
        id: "thread-without-repaint",
        files: [
          {
            path: "src/app.rs",
            source: [...UI_FILE, APPLY_FIXTURES, "        let sender = self.sender.clone();", "        std::thread::spawn(move || {", "            let _ = sender.send(load_rows());", "        });", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "thread-without-repaint", path: "src/app.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
