# Audit stack python go rust

> Релиз v1.26.0. Python/Go/Rust StackPack'и: framework- и language-специфичные правила.

## Контекст

Помимо JS/TS, харнесс и проекты используют Python, Go, Rust. У FastAPI/Django/Flask, net/http/Gin/Echo/Fiber,
Axum/Actix — разные best practices и типичные дефекты.

## Что проверяем

- **Python / FastAPI:** Pydantic response models, dependency injection, async vs sync, auth, status codes, OpenAPI, background tasks.
- **Python / Django:** ORM N+1 (`select_related`/`prefetch_related`), migrations, settings secrets, CSRF, permissions, admin, async.
- **Python / Flask:** app factory, blueprints, config, error handlers, headers, CSRF.
- **Python / SQLAlchemy/Pydantic:** sessions, transactions, N+1, validation, serialization.
- **Go / net/http:** context, timeouts, body limits, error handling, goroutine leaks, race, graceful shutdown.
- **Go / Gin/Echo/Fiber:** middleware order, binding/validation, error handling, auth, CORS, rate limit.
- **Go / GORM:** N+1, transactions, raw SQL, migrations.
- **Rust / Axum/Actix:** extractors, state, error handling, blocking в async, SQLx compile-time queries, panics/unwrap.
- **Rust GUI** — отдельный пак `audit-stack-rust-gui` (1.27): egui, iced, slint, Dioxus, Leptos, gpui, relm4/gtk-rs, winit/wgpu.
- **Language best practices:** typing/errors/context/ownership/async/resource management для каждого языка.

## Точки кода

- `packages/opencode/src/nocowboy/audit/stacks/*`
- `audit/rules/*`, `audit/semantic/*`, `precision/*`

## AC

- FastAPI, Django, Flask, Go net/http/Gin, Rust Axum детектируются и имеют bad/good кейсы.
- Ловятся: FastAPI без response model, Django N+1, Go без timeout/context, Rust unwrap/blocking.
- Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
- Отчёт: stack-секция с evidence.

**Priority:** P1

**Version при импорте:** v1.26.0
