/**
 * Cross-framework Rust GUI StackPack.
 *
 * egui, iced, Slint, Dioxus, Leptos, gpui, relm4/gtk-rs and winit/wgpu disagree
 * about almost everything — retained vs immediate mode, webview vs native, DSL
 * vs Rust — but they share the platform contract underneath: the frame loop is
 * the UI thread, text input arrives as IME events on a scaled surface, and a
 * window sized in physical pixels lies about its size. The rules here are the
 * Rust-side half of that contract, plus the unsafe/FFI discipline a GUI crate
 * needs when it talks to the platform.
 *
 * This pack also answers the packaging question the per-framework packs cannot:
 * `rustGuiTargetMatrix` turns the repository's artifacts into a per-target
 * status, and a target with no bundle, installer or signing step is `unchecked`
 * — never clean.
 *
 * The Tauri web shell (capabilities, CSP, IPC, updater) belongs to the
 * dedicated Tauri pack; only its Rust-side behaviour is in scope here.
 */

import { blockBodies, lineText, sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInBlocks, isRustSource } from "./shared"

const VERSION = "1.0.0"
const SOURCE =
  "winit, wgpu, gtk-rs and platform guidance: event-loop threading, IME input, HiDPI sizing, unsafe/FFI, packaging"

const UNSAFE_BLOCK = /\bunsafe\s*\{/
const TRANSMUTE = /\b(?:std::mem::|core::mem::)?transmute(?:_copy)?\s*(?:<[^>]*>)?\s*\(/g
const WINDOW_EVENT = /fn\s+window_event\s*\([^{};]*\)[^{};]*\{/
const GTK_CONNECT = /\.connect_\w+\s*\([^{};]*\{/
const KEYBOARD_INPUT = /WindowEvent::KeyboardInput/g
const IME_EVENT = /WindowEvent::Ime\b/
/** Reading the composed-text field of a key event, the path IME bypasses. */
const TEXT_READ = /\b(?:event|key_event)\s*\.\s*text\b|\bKeyEvent\s*\{[^}]*\btext\b/
const PHYSICAL_SIZE =
  /\.(?:with_inner_size|with_min_inner_size|set_inner_size)\s*\(\s*(?:[A-Za-z_]\w*::)*PhysicalSize/g

/**
 * An `unsafe` block needs a `// SAFETY:` note that states the invariant the
 * caller upholds. The note may sit on the line above the block or as the first
 * line inside it, which is the two forms the lint accepts.
 */
function unsafeWithoutSafety(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const block of blockBodies(source, UNSAFE_BLOCK)) {
    const before = source.slice(0, block.start).trimEnd()
    const previousLine = before.slice(before.lastIndexOf("\n") + 1)
    const firstLine = block.body.split("\n").find((line) => line.trim() !== "") ?? ""
    if (/\/\/\s*SAFETY:/i.test(previousLine) || /\/\/\s*SAFETY:/i.test(firstLine)) continue
    matches.push({ line: block.line, evidence: lineText(source, block.start) })
  }
  return matches
}

function blockingInEventLoop(source: string): StackRuleMatch[] {
  if (!/\bWindowEvent\b|\bApplicationHandler\b|\bgtk4::|\bgtk::/.test(source)) return []
  return [WINDOW_EVENT, GTK_CONNECT].flatMap((header) => blockingInBlocks(source, header))
}

/**
 * A winit app that reads `KeyEvent::text` without handling `WindowEvent::Ime`
 * types text from a keystroke guess; IME composition (Cyrillic, CJK, dead keys)
 * never reaches the field, so composed input is lost.
 */
function imeBypassed(source: string): StackRuleMatch[] {
  const keys = sourceMatches(source, KEYBOARD_INPUT)
  if (keys.length === 0) return []
  if (IME_EVENT.test(source)) return []
  if (!TEXT_READ.test(source)) return []
  return keys
}

const RULES: StackRule[] = [
  {
    id: "unsafe-without-safety",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Rust GUI `unsafe` blocks",
    message: "An `unsafe` block has no `// SAFETY:` note",
    match: whenPath(isRustSource, (file) => unsafeWithoutSafety(file.source)),
    examples: {
      path: "src/platform/window.rs",
      bad: ["pub fn handle(raw: *mut u64) -> u64 {", "    unsafe { *raw }", "}", ""].join("\n"),
      good: ["pub fn handle(raw: *mut u64) -> u64 {", "    // SAFETY: the caller passes a live pointer for this call.", "    unsafe { *raw }", "}", ""].join("\n"),
    },
    rationale:
      "A GUI crate calls the platform through raw pointers and handles; an `unsafe` block without its invariant written down cannot be reviewed, and the next change to the surrounding code silently breaks the assumption.",
    fix: "State the invariant above the block (`// SAFETY: ...`) or replace the block with a safe wrapper.",
    source: SOURCE,
  },
  {
    id: "transmute",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Rust GUI `transmute` calls",
    message: "`transmute` reinterprets a value without a checked conversion",
    match: whenPath(isRustSource, (file) => sourceMatches(file.source, TRANSMUTE)),
    examples: {
      path: "src/platform/ffi.rs",
      bad: ["pub fn handle(raw: *mut std::ffi::c_void) -> winit::window::WindowId {", "    unsafe { std::mem::transmute(raw) }", "}", ""].join("\n"),
      good: ["pub fn handle(raw: *mut std::ffi::c_void) -> Option<winit::window::WindowId> {", "    if raw.is_null() {", "        return None;", "    }", "    // SAFETY: the caller passes a live window id pointer for this call.", "    Some(unsafe { *(raw as *const winit::window::WindowId) })", "}", ""].join("\n"),
    },
    rationale:
      "`transmute` bypasses every size and alignment check the type system makes; in GUI/FFI code it is how a platform handle turns into the wrong type and a crash inside the event loop.",
    fix: "Use a checked conversion (`TryInto`, `from_raw`) or a documented pointer cast inside a `// SAFETY:` block.",
    source: SOURCE,
  },
  {
    id: "blocking-in-event-loop",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "winit/gtk event loop callbacks",
    message: "An event-loop callback performs a blocking call",
    match: whenPath(isRustSource, (file) => blockingInEventLoop(file.source)),
    examples: {
      path: "src/app.rs",
      bad: ["impl winit::application::ApplicationHandler for App {", "    fn window_event(&mut self, _el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {", "        if let WindowEvent::RedrawRequested = event {", "            std::thread::sleep(std::time::Duration::from_millis(16));", "        }", "    }", "}", ""].join("\n"),
      good: ["impl winit::application::ApplicationHandler for App {", "    fn window_event(&mut self, _el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {", "        if let WindowEvent::RedrawRequested = event {", "            self.renderer.draw(&self.scene);", "        }", "    }", "}", ""].join("\n"),
    },
    rationale:
      "The event loop is the thread that owns the window: a sleep, a filesystem read or a synchronous network call there stops input and repaint for its whole duration and the compositor marks the window unresponsive.",
    fix: "Hand the work to a worker thread and deliver the result through the event loop's proxy (`EventLoopProxy`, `glib::MainContext::spawn_local`).",
    source: SOURCE,
  },
  {
    id: "ime-bypassed",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "winit keyboard text input",
    message: "Typed text is read from `KeyboardInput` without handling IME events",
    match: whenPath(isRustSource, (file) => imeBypassed(file.source)),
    examples: {
      path: "src/input.rs",
      bad: ["fn on_key(buffer: &mut String, event: WindowEvent) {", "    if let WindowEvent::KeyboardInput { event, .. } = event {", "        if let Some(text) = event.text {", "            buffer.push_str(&text);", "        }", "    }", "}", ""].join("\n"),
      good: ["fn on_key(buffer: &mut String, event: WindowEvent) {", "    match event {", "        WindowEvent::KeyboardInput { event, .. } => {", "            if event.state.is_pressed() {", "                buffer.push('#');", "            }", "        }", "        WindowEvent::Ime(ime) => {", "            if let Ime::Commit(text) = ime {", "                buffer.push_str(&text);", "            }", "        }", "        _ => {}", "    }", "}", ""].join("\n"),
    },
    rationale:
      "`KeyEvent::text` is a best-effort ASCII/keysym mapping; composed input — Cyrillic, CJK, dead keys, emoji pickers — arrives only as `WindowEvent::Ime` preedit and commit events, so a handler that ignores them drops or mangles every composed keystroke.",
    fix: "Handle `WindowEvent::Ime` (`Ime::Preedit`/`Ime::Commit`) for text input and keep `KeyboardInput` for shortcuts.",
    source: SOURCE,
  },
  {
    id: "physical-window-size",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "Rust GUI window size",
    message: "The window size is set in physical pixels, so it shrinks on a HiDPI display",
    match: whenPath(isRustSource, (file) => sourceMatches(file.source, PHYSICAL_SIZE)),
    examples: {
      path: "src/main.rs",
      bad: ["fn main() -> winit::error::Result<()> {", "    let window = winit::window::WindowBuilder::new().with_inner_size(winit::dpi::PhysicalSize::new(1024, 768));", "    Ok(())", "}", ""].join("\n"),
      good: ["fn main() -> winit::error::Result<()> {", "    let window = winit::window::WindowBuilder::new().with_inner_size(winit::dpi::LogicalSize::new(1024.0, 768.0));", "    Ok(())", "}", ""].join("\n"),
    },
    rationale:
      "`PhysicalSize` counts device pixels, so the same value renders at half the logical size on a 2x monitor and the layout is unusable on a HiDPI laptop; `LogicalSize` is what the platform scales for the user.",
    fix: "Size windows with `LogicalSize` (or in points) and let the platform apply the scale factor.",
    source: SOURCE,
  },
]

/** Target platforms a Rust GUI artifact is shipped to. */
export const RUST_GUI_TARGETS = ["windows", "macos", "linux", "wasm", "android", "ios"] as const
export type RustGuiTarget = (typeof RUST_GUI_TARGETS)[number]

/** A target is `checked` only when the repository holds its artifact or signing step. */
export type RustGuiTargetStatus = "checked" | "unchecked"

export interface RustGuiTargetRow {
  target: RustGuiTarget
  status: RustGuiTargetStatus
  evidence: readonly string[]
  /** Why the target is not checked; absent when `checked`. */
  reason?: string
}

export interface RustGuiTargetInput {
  /** Repository-relative paths. */
  paths: readonly string[]
  /** Reader for build/CI files; without it only path evidence is available. */
  read?: (path: string) => string | undefined
}

/** Pack ids whose detection makes the target matrix applicable. */
const RUST_GUI_STACK_IDS = ["egui", "iced", "slint", "dioxus", "leptos", "rust-gui"] as const

/** Whether a detected stack list includes a Rust GUI stack. */
export function rustGuiDetected(ids: readonly string[]): boolean {
  return ids.some((id) => (RUST_GUI_STACK_IDS as readonly string[]).includes(id))
}

/** Build and CI files whose content proves a target. */
const BUILD_FILE = /\.(?:ya?ml|toml|sh)$|(?:^|\/)(?:Makefile|Justfile)$/i
/** Content evidence is read from a bounded set of build files. */
const BUILD_FILE_LIMIT = 40
const EVIDENCE_LIMIT = 6

/**
 * A target is proven by an artifact or a build step, never by a directory name:
 * a `src/windows/` module is window-management code, not a Windows installer.
 * Path signals are therefore packaging files; CI and bundler configuration is
 * read separately through `content`.
 */
const TARGET_SIGNALS: Readonly<Record<RustGuiTarget, { paths: RegExp; content: RegExp }>> = {
  windows: {
    paths: /(?:^|\/)windows\.(?:rc|manifest)$|\.(?:wxs|iss|appxmanifest|msix)$/i,
    content: /windows-latest|pc-windows-msvc|signtool|certificate-?thumbprint/i,
  },
  macos: {
    paths: /\.entitlements$|(?:^|\/)Info\.plist$|\.(?:dmg|pkg)$/i,
    content: /macos-latest|apple-darwin|notarytool|codesign/i,
  },
  linux: {
    paths: /\.desktop$|\.appdata\.xml$|\.(?:AppImage|flatpak|deb|rpm)$|(?:^|\/)debian\/(?:control|rules)$/i,
    content: /ubuntu-latest|appimage|flatpak|unknown-linux-gnu/i,
  },
  wasm: {
    paths: /(?:^|\/)Trunk\.toml$|\.wasm$/i,
    content: /wasm32-unknown-unknown|wasm-bindgen|wasm-pack|trunk build/i,
  },
  android: {
    paths: /(?:^|\/)AndroidManifest\.xml$|\.gradle(?:\.kts)?$/i,
    content: /cargo-ndk|aarch64-linux-android|armv7-linux-androideabi|android-ndk|assembleRelease/i,
  },
  ios: {
    paths: /\.xcodeproj\/|\.xcworkspace\/|(?:^|\/)Podfile$/i,
    content: /apple-ios|xcodebuild|cargo-lipo/i,
  },
}

function buildFiles(paths: readonly string[]): string[] {
  return paths.filter((path) => BUILD_FILE.test(path)).slice(0, BUILD_FILE_LIMIT)
}

/** Lines of a build file that prove a target; capped so one file cannot flood the row. */
function contentEvidence(path: string, source: string, signal: RegExp): string[] {
  const lines = source.split(/\r?\n/).filter((entry) => signal.test(entry))
  return [...new Set(lines)].slice(0, 3).map((line) => `${path}: ${line.trim().slice(0, 120)}`)
}

/**
 * Per-target packaging status for a Rust GUI repository. A target is `checked`
 * only when a bundle, installer, CI target or signing step for it exists;
 * otherwise it is `unchecked` with the reason — an absent artifact is never
 * reported as a clean build.
 */
export function rustGuiTargetMatrix(input: RustGuiTargetInput): RustGuiTargetRow[] {
  const paths = [...new Set(input.paths)].sort()
  const builds = buildFiles(paths)
  const sources = new Map<string, string>()
  if (input.read) {
    for (const path of builds) {
      const source = input.read(path)
      if (source !== undefined) sources.set(path, source)
    }
  }
  const rows: RustGuiTargetRow[] = []
  for (const target of RUST_GUI_TARGETS) {
    const signal = TARGET_SIGNALS[target]
    const evidence: string[] = []
    for (const path of paths) if (signal.paths.test(path)) evidence.push(path)
    for (const [path, source] of sources) evidence.push(...contentEvidence(path, source, signal.content))
    const unique = [...new Set(evidence)].slice(0, EVIDENCE_LIMIT)
    rows.push(
      unique.length > 0
        ? { target, status: "checked", evidence: unique }
        : {
            target,
            status: "unchecked",
            evidence: [],
            reason: `no ${target} bundle, installer or signing step in the repository`,
          },
    )
  }
  return rows
}

const EVENT_LOOP_HEAD = [
  "use winit::application::ApplicationHandler;",
  "use winit::event::WindowEvent;",
  "use winit::event_loop::ActiveEventLoop;",
  "use winit::window::WindowId;",
  "",
  "impl ApplicationHandler for App {",
  "    fn window_event(&mut self, _el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {",
]

export const RUST_GUI_PACK: StackPack = {
  id: "rust-gui",
  title: "Rust GUI",
  language: "rust",
  frameworks: [
    "egui",
    "iced",
    "slint",
    "dioxus",
    "leptos",
    "gpui",
    "relm4",
    "gtk-rs",
    "winit",
    "wgpu",
    "tauri",
  ],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: [
      "egui",
      "eframe",
      "iced",
      "slint",
      "dioxus",
      "leptos",
      "gpui",
      "relm4",
      "gtk4",
      "gtk",
      "winit",
      "wgpu",
      "tauri",
    ],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "threading: the frame loop owns the UI thread; blocking work belongs on a worker and returns through a proxy/channel",
      "platform input: IME preedit/commit, dead keys, keyboard navigation, focus and tab order",
      "HiDPI: logical vs physical sizes, scale factor changes at runtime, texture and font scaling",
      "unsafe/FFI: every raw platform handle and conversion carries its invariant",
      "packaging: per-target bundle, installer, signing/notarization and auto-update; an absent artifact is unchecked",
    ],
    idioms: [
      "`winit` event loop callbacks run on the thread that owns the window",
      "`WindowEvent::Ime` is the composed-text path; `KeyEvent::text` is not",
      "`LogicalSize` scales with the monitor; `PhysicalSize` does not",
    ],
    contextRecipe: [
      "the event loop / `ApplicationHandler` implementation",
      "platform bindings under `src/platform/` and their `unsafe` blocks",
      "CI workflows and bundler configuration that produce release artifacts",
    ],
  },
  corpus: {
    clean: [
      {
        id: "platform-clean",
        files: [
          {
            path: "src/app.rs",
            source: [
              ...EVENT_LOOP_HEAD,
              "        match event {",
              "            WindowEvent::Resized(size) => self.resize(size),",
              "            WindowEvent::KeyboardInput { event, .. } => {",
              "                if event.state.is_pressed() {",
              "                    self.handle_shortcut(event);",
              "                }",
              "            }",
              "            WindowEvent::Ime(ime) => self.handle_ime(ime),",
              "            _ => {}",
              "        }",
              "    }",
              "}",
              "",
            ].join("\n"),
          },
          {
            path: "src/platform/ffi.rs",
            source: [
              "pub fn handle(raw: *mut std::ffi::c_void) -> Option<u64> {",
              "    if raw.is_null() {",
              "        return None;",
              "    }",
              "    // SAFETY: the caller passes a live handle for this call.",
              "    unsafe { Some(*(raw as *const u64)) }",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "unsafe-without-safety",
        files: [
          {
            path: "src/platform/ffi.rs",
            source: ["pub fn handle(raw: *mut std::ffi::c_void) -> Option<u64> {", "    unsafe { Some(*(raw as *const u64)) }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "unsafe-without-safety", path: "src/platform/ffi.rs" }],
      },
      {
        id: "transmute",
        files: [
          {
            path: "src/platform/ffi.rs",
            source: ["pub fn window_id(raw: *mut std::ffi::c_void) -> winit::window::WindowId {", "    // SAFETY: the caller passes a live window id pointer for this call.", "    unsafe { std::mem::transmute(raw) }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "transmute", path: "src/platform/ffi.rs" }],
      },
      {
        id: "blocking-in-event-loop",
        files: [
          {
            path: "src/app.rs",
            source: [...EVENT_LOOP_HEAD, "        if let WindowEvent::RedrawRequested = event {", "            std::thread::sleep(std::time::Duration::from_millis(16));", "        }", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-in-event-loop", path: "src/app.rs" }],
      },
      {
        id: "ime-bypassed",
        files: [
          {
            path: "src/input.rs",
            source: ["fn on_key(buffer: &mut String, event: WindowEvent) {", "    if let WindowEvent::KeyboardInput { event, .. } = event {", "        if let Some(text) = event.text {", "            buffer.push_str(&text);", "        }", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "ime-bypassed", path: "src/input.rs" }],
      },
      {
        id: "physical-window-size",
        files: [
          {
            path: "src/main.rs",
            source: ["fn main() -> winit::error::Result<()> {", "    let window = winit::window::WindowBuilder::new().with_inner_size(winit::dpi::PhysicalSize::new(1024, 768));", "    Ok(())", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "physical-window-size", path: "src/main.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
