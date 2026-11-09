/**
 * iced StackPack.
 *
 * iced is Elm-shaped: `update` is the only place a message mutates state and it
 * returns a `Task` for anything asynchronous, while `view` must be a pure
 * function of state. A blocking call in either one blocks the event loop for
 * the whole window, and `mouse_area` used as a click target produces a control
 * with no widget semantics at all — screen readers and keyboard users never see
 * it. The rule set is small on purpose: the type system already enforces the
 * Message/update split.
 */

import { sourceMatches, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { blockingInBlocks, isRustSource } from "./shared"

const VERSION = "1.0.0"
const SOURCE =
  "iced documentation and guide: Elm architecture (update/view), Task commands, widget accessibility"

const UPDATE = /fn\s+update\s*\([^{};]*\)[^{};]*\{/
const VIEW = /fn\s+view\s*\(\s*&self[^{};]*\)[^{};]*\{/
const MOUSE_AREA = /\bmouse_area\s*\(/g
const PRESS = /\.on_press\s*\(|\.on_release\s*\(/

function isIced(source: string): boolean {
  return /\biced::|\buse\s+iced\b/.test(source)
}

function mouseAreaAsControl(source: string): StackRuleMatch[] {
  if (!isIced(source) || !PRESS.test(source)) return []
  return sourceMatches(source, MOUSE_AREA)
}

const APP_HEAD = [
  "use iced::widget::{button, column, text};",
  "use iced::{Element, Task};",
  "",
  "#[derive(Debug, Clone)]",
  "pub enum Message {",
  "    Save,",
  "}",
  "",
  "pub struct App {",
  "    saved: bool,",
  "}",
  "",
]

const RULES: StackRule[] = [
  {
    id: "blocking-in-update",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "iced `update` function",
    message: "`update` performs a blocking call instead of returning a `Task`",
    match: whenPath(isRustSource, (file) => (isIced(file.source) ? blockingInBlocks(file.source, UPDATE) : [])),
    examples: {
      path: "src/app.rs",
      bad: [...APP_HEAD, "impl App {", "    pub fn update(&mut self, message: Message) -> Task<Message> {", "        std::thread::sleep(std::time::Duration::from_secs(2));", "        self.saved = true;", "        Task::none()", "    }", "}", ""].join("\n"),
      good: [...APP_HEAD, "impl App {", "    pub fn update(&mut self, message: Message) -> Task<Message> {", "        match message {", "            Message::Save => Task::perform(save(), |_| Message::Save),", "        }", "    }", "}", ""].join("\n"),
    },
    rationale:
      "`update` runs on the thread that owns the event loop; a sleep or a filesystem read there freezes every window and delays all input for the duration of the call.",
    fix: "Return `Task::perform(...)` from `update` and handle the resulting message; keep the synchronous work out of the event loop.",
    source: SOURCE,
  },
  {
    id: "blocking-in-view",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "iced `view` function",
    message: "`view` performs I/O, so rendering is no longer a pure function of state",
    match: whenPath(isRustSource, (file) => (isIced(file.source) ? blockingInBlocks(file.source, VIEW) : [])),
    examples: {
      path: "src/app.rs",
      bad: [...APP_HEAD, "impl App {", "    pub fn view(&self) -> Element<Message> {", "        let data = std::fs::read_to_string(\"state.txt\").unwrap_or_default();", "        column![text(data), button(\"Save\").on_press(Message::Save)].into()", "    }", "}", ""].join("\n"),
      good: [...APP_HEAD, "impl App {", "    pub fn view(&self) -> Element<Message> {", "        column![text(\"Saved\"), button(\"Save\").on_press(Message::Save)].into()", "    }", "}", ""].join("\n"),
    },
    rationale:
      "iced may call `view` many times per frame and compares its output; side effects there run per redraw, block the loop and make the UI depend on something other than state.",
    fix: "Load the data in a `Task` triggered by a message and keep `view` a pure projection of state.",
    source: SOURCE,
  },
  {
    id: "mouse-area-as-control",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "iced interactive widget semantics",
    message: "`mouse_area` is used as a click target, which has no accessible role",
    match: whenPath(isRustSource, (file) => mouseAreaAsControl(file.source)),
    examples: {
      path: "src/app.rs",
      bad: [...APP_HEAD, "impl App {", "    pub fn view(&self) -> Element<Message> {", "        iced::widget::mouse_area(text(\"x\")).on_press(Message::Save).into()", "    }", "}", ""].join("\n"),
      good: [...APP_HEAD, "impl App {", "    pub fn view(&self) -> Element<Message> {", "        button(\"Save\").on_press(Message::Save).into()", "    }", "}", ""].join("\n"),
    },
    rationale:
      "`mouse_area` forwards pointer events without declaring a widget, so accesskit exposes nothing and a keyboard user cannot reach the control it imitates.",
    fix: "Use `button`, `checkbox` or another widget with semantics; keep `mouse_area` for gestures that are not controls.",
    source: SOURCE,
  },
]

export const ICED_PACK: StackPack = {
  id: "iced",
  title: "iced",
  language: "rust",
  frameworks: ["iced"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["iced"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "Elm architecture: state only in the application struct, every mutation through `Message`/`update`",
      "async work expressed as `Task` (formerly `Command`) and `Subscription`, never inline in `update` or `view`",
      "accessibility: widgets with semantics instead of raw `mouse_area`, theme contrast, keyboard focus",
      "windows, high-DPI sizes and theme tokens instead of hard-coded colors and pixel values",
    ],
    idioms: [
      "`fn update(&mut self, message: Message) -> Task<Message>` is the only state transition",
      "`fn view(&self) -> Element<Message>` is pure",
      "`Task::perform(future, Message::Done)` schedules async work on the runtime",
    ],
    contextRecipe: [
      "the application struct and its `update`/`view` implementations",
      "the `Task` and `Subscription` functions it schedules",
      "the theme and `window::Settings` configuration",
    ],
  },
  corpus: {
    clean: [
      {
        id: "task-driven-clean",
        files: [
          {
            path: "src/app.rs",
            source: [...APP_HEAD, "impl App {", "    pub fn update(&mut self, message: Message) -> Task<Message> {", "        match message {", "            Message::Save => Task::perform(save(), |_| Message::Save),", "        }", "    }", "", "    pub fn view(&self) -> Element<Message> {", "        column![text(\"Saved\"), button(\"Save\").on_press(Message::Save)].into()", "    }", "}", ""].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "blocking-in-update",
        files: [
          {
            path: "src/app.rs",
            source: [...APP_HEAD, "impl App {", "    pub fn update(&mut self, message: Message) -> Task<Message> {", "        std::thread::sleep(std::time::Duration::from_secs(2));", "        self.saved = true;", "        Task::none()", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-in-update", path: "src/app.rs" }],
      },
      {
        id: "blocking-in-view",
        files: [
          {
            path: "src/app.rs",
            source: [...APP_HEAD, "impl App {", "    pub fn view(&self) -> Element<Message> {", "        let data = std::fs::read_to_string(\"state.txt\").unwrap_or_default();", "        column![text(data), button(\"Save\").on_press(Message::Save)].into()", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-in-view", path: "src/app.rs" }],
      },
      {
        id: "mouse-area-as-control",
        files: [
          {
            path: "src/app.rs",
            source: [...APP_HEAD, "impl App {", "    pub fn view(&self) -> Element<Message> {", "        iced::widget::mouse_area(text(\"x\")).on_press(Message::Save).into()", "    }", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "mouse-area-as-control", path: "src/app.rs" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
