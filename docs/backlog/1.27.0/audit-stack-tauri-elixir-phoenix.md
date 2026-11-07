# Audit stack tauri elixir phoenix

> Релиз v1.27.0. Rust/Tauri и Elixir/Phoenix — в базовой матрице, значит нужны StackPack'и.

## Контекст

В базовом списке есть Rust/Tauri и Elixir/Phoenix. Это не «ещё два языка»: Tauri — это Rust + webview + capabilities,
а Phoenix — OTP/LiveView/Ecto. Общие правила их не покрывают.

## Что проверяем

- **Rust/Tauri:** capabilities/allowlist (не «всё разрешено»), CSP, IPC-команды и валидация входа, updater-подписи,
  sidecar, secrets, webview-навигация, bundle/размер, panic/unwrap, blocking в async.
- **Rust (общее):** Axum/Actix extractors, state, error handling, SQLx, ownership/async, resource cleanup.
- **Rust native GUI** (egui/iced/slint/Dioxus/Leptos/gpui/relm4) — отдельный пак `audit-stack-rust-gui`; Tauri здесь только webview-вариант.
- **Elixir/Phoenix:** OTP supervision, LiveView (assigns, sockets, auth), Ecto N+1, migrations, channels,
  auth, `runtime.exs`/secrets, releases, cluster/limits.
- **Elixir (общее):** pattern matching, `with`, processes, supervision, timeouts, backpressure.
- **Framework detection:** `tauri.conf.json`, `src-tauri/`, `mix.exs`, `config/runtime.exs`, `lib/*_web/`.

## Точки кода

- `packages/opencode/src/nocowboy/audit/stacks/*`
- `audit/rules/*`, `audit/semantic/*`, `precision/*`

## AC

- Tauri и Phoenix детектируются; есть bad/good кейсы.
- Ловятся: Tauri capabilities «all», CSP off, IPC без валидации; Phoenix LiveView без auth, Ecto N+1, миграция без rollback.
- Clean-кейсы без FP; неподдержанный стек — unchecked.
- Отчёт: stack-секция с evidence.

**Priority:** P1

**Version при импорте:** v1.27.0
