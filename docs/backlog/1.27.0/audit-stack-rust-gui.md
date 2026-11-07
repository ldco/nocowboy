# Audit stack rust gui

> Релиз v1.27.0. Rust — не только сервер: GUI-фреймворки — отдельный класс артефактов с своими правилами.

## Контекст

Сейчас Rust-пак покрывает Axum/Actix/SQLx (сервер). Но Rust GUI — это другая модель: immediate-mode, retained,
webview, GTK, WASM. У egui, iced, slint, Dioxus, Leptos, gpui, relm4/gtk-rs разные архитектуры, лицензии и
платформенные требования. Общие серверные правила их не покрывают.

## Что проверяем

- **egui/eframe:** состояние immediate-mode, accessibility (accesskit), keyboard/focus, high-DPI, шрифты/Unicode,
  IME, repaint/CPU, persistence, native dialogs, WASM, никакого blocking в UI-потоке, упаковка.
- **iced:** Elm-архитектура (Message/update/view), commands/subscriptions, async-задачи, accessibility, темы,
  high-DPI, окна, упаковка.
- **slint:** `.slint` DSL, property binding, models/callbacks, accessibility, styling, **лицензия (GPL/commercial/
  royalty-free)**, MCU/embedded, упаковка.
- **Dioxus:** компоненты/signals, SSR/web/desktop/mobile, assets, hot reload, routing, async, accessibility.
- **Leptos:** signals, SSR/hydration, server functions, routing, WASM, CSRF/server functions, accessibility, упаковка.
- **gpui:** GPU/retained, platform integration, accessibility, стабильность API и лицензия; высокий риск — помечать.
- **relm4/gtk-rs:** GTK4/libadwaita, main loop, потоки, accessibility, платформенные зависимости, упаковка.
- **winit/wgpu:** lifecycle, input, high-DPI, surface loss, unsafe, accessibility (своя), упаковка.
- **Tauri (webview):** capabilities/CSP/IPC/updater — см. `audit-stack-tauri-elixir-phoenix`.

## Сквозные проверки

- Платформа: tray/menus/file dialogs/notifications, Windows/macOS/Linux/WASM/mobile.
- Упаковка/подпись/нотаризация, auto-update, crash reporting; без артефакта — unchecked.
- Accessibility, i18n/RTL, IME, шрифты, high-DPI.
- Безопасность: unsafe/FFI/sandbox, secrets, сеть.
- Производительность: frame time/CPU/GPU, размер бинарника, память.
- Лицензии: slint/gpui и др. — проверяются, не предполагаются.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/stacks/rust-gui/*`
- `audit/rules/*`, `audit/semantic/*`, `precision/corpus/rust-gui/`

## AC

- Минимум egui, iced, slint, Dioxus, Leptos, Tauri детектируются; есть bad/good кейсы.
- Ловятся: blocking в UI, отсутствие a11y, high-DPI/IME, лицензия slint, unsafe/FFI, упаковка/подпись.
- Clean-кейсы без FP; без native-артефакта — unchecked, не clean.
- Отчёт: Rust GUI-секция с evidence и target matrix.

**Priority:** P1

**Version при импорте:** v1.27.0
