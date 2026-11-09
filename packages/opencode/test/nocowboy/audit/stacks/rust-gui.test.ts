/**
 * Rust GUI StackPacks: detection, the cross-framework defects, clean-case zero
 * false positives and the packaging matrix.
 *
 * The packs' own fixtures and corpus are executed by the shared conformance
 * suite at load time. This file proves the end-to-end behaviour: detection from
 * a real manifest, rules over a file set, coverage, the report section and the
 * target matrix that keeps an absent artifact `unchecked` instead of clean.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  RUST_GUI_TARGETS,
  STACK_CATALOG,
  STACK_CONFORMANCE_SUITE,
  createStackPackRegistry,
  detectStacks,
  renderRustGuiSection,
  renderStackSection,
  runStackAudit,
  rustGuiTargetMatrix,
  scanStack,
  stackRuleId,
  type StackDetectionInput,
  type StackPack,
  type StackSource,
} from "../../../../src/nocowboy/audit/stacks"
import { isStackManifestPath } from "../../../../src/nocowboy/audit/stacks/manifest"
import { DIOXUS_PACK } from "../../../../src/nocowboy/audit/stacks/packs/dioxus"
import { EGUI_PACK } from "../../../../src/nocowboy/audit/stacks/packs/egui"
import { ICED_PACK } from "../../../../src/nocowboy/audit/stacks/packs/iced"
import { LEPTOS_PACK } from "../../../../src/nocowboy/audit/stacks/packs/leptos"
import { RUST_GUI_PACK } from "../../../../src/nocowboy/audit/stacks/packs/rust-gui"
import { SLINT_PACK } from "../../../../src/nocowboy/audit/stacks/packs/slint"
import { runAuditWorkflow } from "../../../../src/nocowboy/audit/workflow"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-rust-gui-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function source(path: string, source: string): StackSource {
  return { path, source }
}

function detectionInput(files: readonly StackSource[]): StackDetectionInput {
  return {
    paths: files.map((file) => file.path),
    manifests: files.filter((file) => isStackManifestPath(file.path)),
  }
}

function cargo(dependencies: string): string {
  return ['[package]', 'name = "ui"', 'version = "0.1.0"', "", "[dependencies]", dependencies, ""].join("\n")
}

const registry = createStackPackRegistry()

const PACKS: readonly StackPack[] = [EGUI_PACK, ICED_PACK, SLINT_PACK, DIOXUS_PACK, LEPTOS_PACK, RUST_GUI_PACK]

const EGUI_BAD = [
  source("Cargo.toml", cargo('egui = "0.29"\neframe = "0.29"')),
  source(
    "src/app.rs",
    [
      "use eframe::egui;",
      "",
      "impl eframe::App for App {",
      "    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {",
      "        let body = std::fs::read_to_string(\"state.json\").unwrap_or_default();",
      "        self.rows = body.lines().map(str::to_owned).collect();",
      "        if ui.button(\"\").clicked() {",
      "            save();",
      "        }",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main.rs",
    [
      "fn main() -> eframe::Result<()> {",
      "    let options = eframe::NativeOptions {",
      "        viewport: egui::ViewportBuilder::default().with_scale_factor_override(1.0),",
      "        ..Default::default()",
      "    };",
      "    eframe::run_native(\"ui\", options, Box::new(|_cc| Ok(Box::new(App::default()))))",
      "}",
      "",
    ].join("\n"),
  ),
]

const EGUI_CLEAN = [
  source("Cargo.toml", cargo('egui = "0.29"\neframe = "0.29"')),
  source(
    "src/app.rs",
    [
      "use eframe::egui;",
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
  ),
  source(
    "src/main.rs",
    [
      "fn main() -> eframe::Result<()> {",
      "    let options = eframe::NativeOptions {",
      "        viewport: egui::ViewportBuilder::default().with_inner_size(egui::vec2(1024.0, 768.0)),",
      "        ..Default::default()",
      "    };",
      "    eframe::run_native(\"ui\", options, Box::new(|_cc| Ok(Box::new(App::default()))))",
      "}",
      "",
    ].join("\n"),
  ),
]

const ICED_BAD = [
  source("Cargo.toml", cargo('iced = "0.13"')),
  source(
    "src/app.rs",
    [
      "use iced::{Element, Task};",
      "",
      "impl App {",
      "    pub fn update(&mut self, message: Message) -> Task<Message> {",
      "        std::thread::sleep(std::time::Duration::from_secs(2));",
      "        Task::none()",
      "    }",
      "",
      "    pub fn view(&self) -> Element<Message> {",
      "        let data = std::fs::read_to_string(\"state.txt\").unwrap_or_default();",
      "        iced::widget::column![iced::widget::text(data)].into()",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const ICED_CLEAN = [
  source("Cargo.toml", cargo('iced = "0.13"')),
  source(
    "src/app.rs",
    [
      "use iced::widget::{button, column, text};",
      "use iced::{Element, Task};",
      "",
      "impl App {",
      "    pub fn update(&mut self, message: Message) -> Task<Message> {",
      "        Task::perform(save(), |_| Message::Saved)",
      "    }",
      "",
      "    pub fn view(&self) -> Element<Message> {",
      "        column![text(\"saved\"), button(\"Save\").on_press(Message::Save)].into()",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const SLINT_BAD = [
  source("Cargo.toml", cargo('slint = "1.8"')),
  source(
    "ui/main.slint",
    ["export component MainWindow inherits Window {", "    TouchArea {", "        clicked => { self.status = \"on\"; }", "    }", "}", ""].join("\n"),
  ),
  source(
    "src/main.rs",
    ["fn main() -> Result<(), slint::PlatformError> {", "    let ui = MainWindow::new()?;", "    ui.on_save(move || {", "        let body = std::fs::read_to_string(\"state.json\").unwrap_or_default();", "        println!(\"{body}\");", "    });", "    ui.run()", "}", ""].join("\n"),
  ),
]

const SLINT_CLEAN = [
  source("Cargo.toml", ['[package]', 'name = "ui"', 'version = "0.1.0"', 'license = "GPL-3.0-only"', "", "[dependencies]", 'slint = "1.8"', ""].join("\n")),
  source(
    "ui/main.slint",
    ["export component MainWindow inherits Window {", "    TouchArea {", "        accessible-role: button;", "        clicked => { self.status = \"on\"; }", "    }", "}", ""].join("\n"),
  ),
  source(
    "src/main.rs",
    ["fn main() -> Result<(), slint::PlatformError> {", "    let ui = MainWindow::new()?;", "    ui.on_save(move || {", "        println!(\"saved\");", "    });", "    ui.run()", "}", ""].join("\n"),
  ),
]

const DIOXUS_BAD = [
  source("Cargo.toml", cargo('dioxus = "0.6"')),
  source(
    "src/components/counter.rs",
    [
      "use dioxus::prelude::*;",
      "",
      "#[component]",
      "fn Counter() -> Element {",
      "    let mut count = use_signal(|| 0);",
      "    let data = std::fs::read_to_string(\"config.toml\").unwrap_or_default();",
      "    rsx! { div { onclick: move |_| count += 1, \"{count}\" } }",
      "}",
      "",
    ].join("\n"),
  ),
]

const DIOXUS_CLEAN = [
  source("Cargo.toml", cargo('dioxus = "0.6"')),
  source(
    "src/components/counter.rs",
    [
      "use dioxus::prelude::*;",
      "",
      "#[component]",
      "fn Counter() -> Element {",
      "    let mut count = use_signal(|| 0);",
      "    let data = use_resource(|| async { load_config().await });",
      "    rsx! { button { onclick: move |_| count += 1, \"{count}\" } }",
      "}",
      "",
    ].join("\n"),
  ),
]

const LEPTOS_BAD = [
  source("Cargo.toml", cargo('leptos = "0.7"')),
  source(
    "src/components/counter.rs",
    [
      "use leptos::prelude::*;",
      "",
      "#[component]",
      "pub fn Counter() -> impl IntoView {",
      "    let (count, set_count) = signal(0);",
      "    view! { <div on:click=move |_| set_count.update(|n| *n += 1)>{count}</div> }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/server/data.rs",
    ["#[server(SaveState)]", "pub async fn save_state(state: State) -> Result<(), ServerFnError> {", "    std::fs::write(\"state.json\", state.body)?;", "    Ok(())", "}", ""].join("\n"),
  ),
]

const LEPTOS_CLEAN = [
  source("Cargo.toml", cargo('leptos = "0.7"')),
  source(
    "src/components/counter.rs",
    [
      "use leptos::prelude::*;",
      "",
      "#[component]",
      "pub fn Counter() -> impl IntoView {",
      "    let (count, set_count) = signal(0);",
      "    view! { <button on:click=move |_| set_count.update(|n| *n += 1)>{count}</button> }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/server/data.rs",
    ["#[server(SaveState)]", "pub async fn save_state(state: State) -> Result<(), ServerFnError> {", "    tokio::fs::write(\"state.json\", state.body).await?;", "    Ok(())", "}", ""].join("\n"),
  ),
]

const WINIT_BAD = [
  source("Cargo.toml", cargo('winit = "0.30"')),
  source(
    "src/app.rs",
    [
      "use winit::event::WindowEvent;",
      "",
      "impl winit::application::ApplicationHandler for App {",
      "    fn window_event(&mut self, _el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {",
      "        if let WindowEvent::RedrawRequested = event {",
      "            std::thread::sleep(std::time::Duration::from_millis(16));",
      "        }",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/input.rs",
    [
      "fn on_key(buffer: &mut String, event: WindowEvent) {",
      "    if let WindowEvent::KeyboardInput { event, .. } = event {",
      "        if let Some(text) = event.text {",
      "            buffer.push_str(&text);",
      "        }",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main.rs",
    ["fn main() -> winit::error::Result<()> {", "    let window = winit::window::WindowBuilder::new().with_inner_size(winit::dpi::PhysicalSize::new(1024, 768));", "    Ok(())", "}", ""].join("\n"),
  ),
]

const WINIT_CLEAN = [
  source("Cargo.toml", cargo('winit = "0.30"')),
  source(
    "src/app.rs",
    [
      "use winit::event::WindowEvent;",
      "",
      "impl winit::application::ApplicationHandler for App {",
      "    fn window_event(&mut self, _el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {",
      "        match event {",
      "            WindowEvent::Resized(size) => self.resize(size),",
      "            WindowEvent::KeyboardInput { event, .. } => self.shortcut(event),",
      "            WindowEvent::Ime(ime) => self.compose(ime),",
      "            _ => {}",
      "        }",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/platform/ffi.rs",
    [
      "pub fn handle(raw: *mut u64) -> u64 {",
      "    // SAFETY: the caller passes a live pointer for the duration of the call.",
      "    unsafe { *raw }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main.rs",
    ["fn main() -> winit::error::Result<()> {", "    let window = winit::window::WindowBuilder::new().with_inner_size(winit::dpi::LogicalSize::new(1024.0, 768.0));", "    Ok(())", "}", ""].join("\n"),
  ),
]

const TAURI_PROJECT = [
  source("Cargo.toml", cargo('tauri = "2.0"')),
  source("tauri.conf.json", '{ "productName": "ui", "build": { "frontendDist": "../dist" } }\n'),
  source("src-tauri/tauri.conf.json", '{ "productName": "ui", "app": { "windows": [] } }\n'),
  source(
    "src/main.rs",
    ["fn main() {", "    tauri::Builder::default().run(tauri::generate_context!()).expect(\"tauri\");", "}", ""].join("\n"),
  ),
]

describe("Rust GUI detection", () => {
  test("egui, iced, slint, Dioxus, Leptos and Tauri are detected from their manifests", () => {
    const files = [
      source(
        "Cargo.toml",
        cargo(
          ['egui = "0.29"', 'iced = "0.13"', 'slint = "1.8"', 'dioxus = "0.6"', 'leptos = "0.7"', 'tauri = "2.0"'].join("\n"),
        ),
      ),
    ]
    const detection = detectStacks(detectionInput(files))
    const ids = detection.stacks.map((stack) => stack.id)
    for (const id of ["egui", "iced", "slint", "dioxus", "leptos", "tauri", "rust-gui"]) expect(ids).toContain(id)
    const tauri = detection.stacks.find((stack) => stack.id === "tauri")
    expect(tauri?.evidence.join(" ")).toContain("declares tauri")
    const cross = detection.stacks.find((stack) => stack.id === "rust-gui")
    expect(cross?.language).toBe("rust")
  })

  test("a Tauri crate runs both the Rust-side pack and the Tauri web-shell pack", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(TAURI_PROJECT), files: TAURI_PROJECT })
    const rust = result.coverage.find((entry) => entry.id === "rust-gui")
    expect(rust?.status).toBe("checked")
    const web = result.coverage.find((entry) => entry.id === "tauri")
    expect(web?.status).toBe("checked")
    expect(web?.ranRules).toContain(stackRuleId("tauri", "capabilities-all"))
  })

  test("a .slint file alone detects Slint through its file convention", () => {
    const files = [source("ui/main.slint", "export component App inherits Window { }\n")]
    const detection = detectStacks({ paths: files.map((file) => file.path), manifests: [] })
    expect(detection.stacks.map((stack) => stack.id)).toContain("slint")
  })
})

describe("Rust GUI pack conformance", () => {
  test("every pack passes the shared conformance suite against its catalogue row", () => {
    for (const pack of PACKS) {
      const descriptor = STACK_CATALOG.find((entry) => entry.id === pack.id)
      expect(descriptor?.implemented).toBe(true)
      expect(STACK_CONFORMANCE_SUITE.run({ pack, descriptor })).toEqual([])
    }
  })

  test("a rule gives the same answer on repeated invocations", () => {
    for (const pack of PACKS) {
      for (const rule of pack.rules) {
        const file = { path: rule.examples.path, source: rule.examples.bad }
        expect(rule.match(file)).toEqual(rule.match(file))
      }
    }
  })
})

describe("Rust GUI rule fixtures", () => {
  test("every pack fires its bad fixture and stays silent on its good one", () => {
    for (const pack of PACKS) {
      for (const rule of pack.rules) {
        expect(rule.match({ path: rule.examples.path, source: rule.examples.bad }).length).toBeGreaterThan(0)
        expect(rule.match({ path: rule.examples.path, source: rule.examples.good })).toEqual([])
      }
    }
  })

  test("the packs declare the defects the item requires", () => {
    const ids = new Set(PACKS.flatMap((pack) => pack.rules.map((rule) => `${pack.id}/${rule.id}`)))
    for (const required of [
      "egui/blocking-ui-thread",
      "egui/scale-factor-override",
      "egui/button-empty-label",
      "iced/mouse-area-as-control",
      "slint/license-undeclared",
      "slint/touch-area-no-accessible-role",
      "dioxus/div-click-no-role",
      "leptos/nondeterministic-in-view",
      "rust-gui/unsafe-without-safety",
      "rust-gui/transmute",
      "rust-gui/blocking-in-event-loop",
      "rust-gui/ime-bypassed",
      "rust-gui/physical-window-size",
    ]) {
      expect(ids.has(required)).toBe(true)
    }
  })
})

describe("Rust GUI findings", () => {
  test("an egui app with blocking, an unnamed button and a forced scale is checked and reported", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(EGUI_BAD), files: EGUI_BAD })
    const row = result.coverage.find((entry) => entry.id === "egui")
    expect(row?.status).toBe("checked")
    expect(row?.language).toBe("rust")
    expect(row?.ranRules).toContain(stackRuleId("egui", "blocking-ui-thread"))
    const rules = new Set(result.findings.map((finding) => finding.ruleId))
    expect(rules.has(stackRuleId("egui", "blocking-ui-thread"))).toBe(true)
    expect(rules.has(stackRuleId("egui", "button-empty-label"))).toBe(true)
    expect(rules.has(stackRuleId("egui", "scale-factor-override"))).toBe(true)
    const blocking = result.findings.find((finding) => finding.ruleId === stackRuleId("egui", "blocking-ui-thread"))
    expect(blocking?.path).toBe("src/app.rs")
    expect(blocking?.evidence[0]).toContain("std::fs::read_to_string")
  })

  test("iced reports blocking in update and in view; winit reports the event loop and IME", async () => {
    const iced = await runStackAudit({ registry, detection: detectionInput(ICED_BAD), files: ICED_BAD })
    const icedRules = new Set(iced.findings.map((finding) => finding.ruleId))
    expect(icedRules.has(stackRuleId("iced", "blocking-in-update"))).toBe(true)
    expect(icedRules.has(stackRuleId("iced", "blocking-in-view"))).toBe(true)

    const winit = await runStackAudit({ registry, detection: detectionInput(WINIT_BAD), files: WINIT_BAD })
    const winitRules = new Set(winit.findings.map((finding) => finding.ruleId))
    expect(winitRules.has(stackRuleId("rust-gui", "blocking-in-event-loop"))).toBe(true)
    expect(winitRules.has(stackRuleId("rust-gui", "ime-bypassed"))).toBe(true)
    expect(winitRules.has(stackRuleId("rust-gui", "physical-window-size"))).toBe(true)
  })

  test("Dioxus and Leptos report blocking render and an inaccessible click target", async () => {
    const dioxus = await runStackAudit({ registry, detection: detectionInput(DIOXUS_BAD), files: DIOXUS_BAD })
    const dioxusRules = new Set(dioxus.findings.map((finding) => finding.ruleId))
    expect(dioxusRules.has(stackRuleId("dioxus", "blocking-in-component"))).toBe(true)
    expect(dioxusRules.has(stackRuleId("dioxus", "div-click-no-role"))).toBe(true)

    const leptos = await runStackAudit({ registry, detection: detectionInput(LEPTOS_BAD), files: LEPTOS_BAD })
    const leptosRules = new Set(leptos.findings.map((finding) => finding.ruleId))
    expect(leptosRules.has(stackRuleId("leptos", "div-click-no-role"))).toBe(true)
    expect(leptosRules.has(stackRuleId("leptos", "blocking-in-server-fn"))).toBe(true)
  })

  test("the Slint licence rule reads the manifest the run selected", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(SLINT_BAD), files: SLINT_BAD })
    const row = result.coverage.find((entry) => entry.id === "slint")
    expect(row?.status).toBe("checked")
    expect(row?.files).toBe(3)
    const licence = result.findings.find((finding) => finding.ruleId === stackRuleId("slint", "license-undeclared"))
    expect(licence?.path).toBe("Cargo.toml")
    expect(licence?.evidence[0]).toContain('slint = "1.8"')
    const rules = new Set(result.findings.map((finding) => finding.ruleId))
    expect(rules.has(stackRuleId("slint", "touch-area-no-accessible-role"))).toBe(true)
    expect(rules.has(stackRuleId("slint", "callback-blocking"))).toBe(true)
  })

  test("clean Rust GUI projects produce no finding", async () => {
    for (const project of [EGUI_CLEAN, ICED_CLEAN, SLINT_CLEAN, DIOXUS_CLEAN, LEPTOS_CLEAN, WINIT_CLEAN]) {
      const result = await runStackAudit({ registry, detection: detectionInput(project), files: project })
      expect(result.findings).toEqual([])
    }
  })
})

describe("Rust GUI precision", () => {
  const DIOXUS_CARD = [
    "use dioxus::prelude::*;",
    "",
    "#[component]",
    "fn Card() -> Element {",
    "    rsx! { div { class: \"card\", button { onclick: move |_| save(), \"Save\" } } }",
    "}",
    "",
  ].join("\n")

  test("a clickable child is not attributed to its parent div", () => {
    expect(scanStack(DIOXUS_PACK, [source("src/components/card.rs", DIOXUS_CARD)])).toEqual([])
  })

  test("a role on the clickable div suppresses the finding in both rsx and view", () => {
    const dioxus = [
      "use dioxus::prelude::*;",
      "",
      "#[component]",
      "fn Card() -> Element {",
      '    rsx! { div { role: "button", tabindex: "0", onclick: move |_| save(), "Save" } }',
      "}",
      "",
    ].join("\n")
    expect(scanStack(DIOXUS_PACK, [source("src/components/card.rs", dioxus)])).toEqual([])

    const leptos = [
      "use leptos::prelude::*;",
      "",
      "#[component]",
      "pub fn Card() -> impl IntoView {",
      '    view! { <div role="button" tabindex="0" on:click=move |_| save()>"Save"</div> }',
      "}",
      "",
    ].join("\n")
    expect(scanStack(LEPTOS_PACK, [source("src/components/card.rs", leptos)])).toEqual([])
  })

  test("the slint licence rule reads only a manifest the run selected", async () => {
    const files = SLINT_BAD.filter((file) => file.path !== "Cargo.toml")
    const result = await runStackAudit({ registry, detection: detectionInput(files), files })
    const row = result.coverage.find((entry) => entry.id === "slint")
    expect(row?.status).toBe("checked")
    expect(row?.files).toBe(2)
    expect(result.findings.some((finding) => finding.ruleId === stackRuleId("slint", "license-undeclared"))).toBe(false)
  })

  test("a SAFETY note on the first line inside the block is accepted", () => {
    const rule = RUST_GUI_PACK.rules.find((entry) => entry.id === "unsafe-without-safety")
    if (!rule) throw new Error("unsafe-without-safety rule is missing")
    const documented = [
      "pub fn handle(raw: *mut u64) -> u64 {",
      "    unsafe {",
      "        // SAFETY: the caller passes a live pointer for this call.",
      "        *raw",
      "    }",
      "}",
      "",
    ].join("\n")
    expect(rule.match({ path: "src/platform/window.rs", source: documented })).toEqual([])
    const bare = ["pub fn handle(raw: *mut u64) -> u64 {", "    unsafe { *raw }", "}", ""].join("\n")
    expect(rule.match({ path: "src/platform/window.rs", source: bare }).length).toBeGreaterThan(0)
  })
})

describe("Rust GUI packaging matrix", () => {
  test("a target without an artifact is unchecked with its reason", () => {
    const rows = rustGuiTargetMatrix({ paths: ["Cargo.toml", "src/main.rs"] })
    expect(rows.map((row) => row.target)).toEqual([...RUST_GUI_TARGETS])
    for (const row of rows) {
      expect(row.status).toBe("unchecked")
      expect(row.evidence).toEqual([])
      expect(row.reason).toContain("no")
    }
  })

  test("a bundle, CI target or signing step checks exactly its own target", () => {
    const files = new Map([
      [".github/workflows/release.yml", "jobs:\n  mac:\n    runs-on: macos-latest\n    steps:\n      - run: notarytool submit app.dmg\n"],
      ["packaging/app.desktop", "[Desktop Entry]\nName=UI\n"],
      ["packaging/windows/ui.wxs", "<Wix />\n"],
    ])
    const rows = rustGuiTargetMatrix({
      paths: [...files.keys()],
      read: (path) => files.get(path),
    })
    const status = Object.fromEntries(rows.map((row) => [row.target, row.status]))
    expect(status.macos).toBe("checked")
    expect(status.linux).toBe("checked")
    expect(status.windows).toBe("checked")
    expect(status.wasm).toBe("unchecked")
    expect(status.android).toBe("unchecked")
    expect(status.ios).toBe("unchecked")
    const macos = rows.find((row) => row.target === "macos")
    expect(macos?.evidence.join(" ")).toContain("notarytool")
  })

  test("a platform source module is not a packaged target", () => {
    const rows = rustGuiTargetMatrix({ paths: ["src/windows/mod.rs", "src/macos/window.rs", "src/linux/surface.rs"] })
    expect(rows.every((row) => row.status === "unchecked")).toBe(true)
  })

  test("the section renders the matrix with evidence and no clean claim for a missing artifact", () => {
    const rows = rustGuiTargetMatrix({
      paths: [".github/workflows/release.yml"],
      read: () => "jobs:\n  linux:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cargo build --target x86_64-unknown-linux-gnu\n",
    })
    const text = renderRustGuiSection(rows).join("\n")
    expect(text).toContain("## Rust GUI")
    expect(text).toContain("| target | status | evidence |")
    expect(text).toContain("linux")
    expect(text).toContain("unknown-linux-gnu")
    expect(text).toContain("unchecked")
    expect(text).not.toMatch(/\| clean \|/)
    expect(text).toContain("never clean")
  })
})

describe("Rust GUI in the audit workflow", () => {
  test("the workflow carries the matrix and the stack report carries the evidence", async () => {
    const root = project({
      "Cargo.toml": cargo('egui = "0.29"'),
      "src/app.rs": [
        "use eframe::egui;",
        "",
        "impl eframe::App for App {",
        "    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {",
        "        let body = std::fs::read_to_string(\"state.json\").unwrap_or_default();",
        "        self.rows = body.lines().map(str::to_owned).collect();",
        "    }",
        "}",
        "",
      ].join("\n"),
      ".github/workflows/release.yml": "jobs:\n  mac:\n    runs-on: macos-latest\n    steps:\n      - run: notarytool submit app.dmg\n",
    })
    const result = await runAuditWorkflow({ root, mode: "full", seenPath: null, cachePath: null })
    expect(result.findings.map((finding) => finding.ruleId)).toContain("stack/egui/blocking-ui-thread")
    const status = Object.fromEntries((result.rustGui ?? []).map((row) => [row.target, row.status]))
    expect(status.macos).toBe("checked")
    expect(status.windows).toBe("unchecked")

    const stackText = renderStackSection(result.stacks.coverage).join("\n")
    expect(stackText).toContain("Cargo.toml declares egui")
    expect(stackText).toContain("stack/egui/blocking-ui-thread")
    expect(stackText).toContain("std::fs::read_to_string")
    const guiText = renderRustGuiSection(result.rustGui ?? []).join("\n")
    expect(guiText).toContain("notarytool")
    expect(guiText).toContain("windows")
    expect(guiText).toContain("unchecked")
  })

  test("a repository with no Rust GUI stack carries no target matrix", async () => {
    const root = project({
      "package.json": JSON.stringify({ name: "web", dependencies: { express: "5.0.0" } }),
      "src/app.ts": "import express from \"express\"\n",
    })
    const result = await runAuditWorkflow({ root, mode: "full", seenPath: null, cachePath: null })
    expect(result.rustGui).toBeUndefined()
  })
})
