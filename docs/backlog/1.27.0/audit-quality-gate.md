# Audit quality gate

> Релиз v1.27.0. «Лучший аудит» — это измеренное качество, а не маркетинг.

## Контекст

Метрики DER/ADR/FPSR и precision есть, но нет релизного гейта качества самого аудита. Без него домены
можно объявить готовыми, не доказав, что они не шумят.

## Что делает

- Per-domain corpus (clean + defect) и целевые FPSR/DER/ADR: security (ASVS/CWE), legal (152-ФЗ), devops (инструменты), ui/ux, design, api/db, deps, perf, code-quality.
- Per-StackPack corpus: каждый поддержанный фреймворк (Next.js, SvelteKit, Nuxt, Express/Fastify/Nest/Hono/Koa, FastAPI, Go, Rust, Tauri, Phoenix, Spring, Laravel, Laravel Octane, Symfony, RoadRunner, FrankenPHP, Swoole, Rails, .NET) имеет clean/defect кейсы и метрики.
- RISE/PM4/NoCowboy: corpus по столпам, PM4-профилю и профилю харнесса (CLI/TUI, MCP, library/SDK, web UI); нативные гейты обоих проектов входят в метрики.
- Mobile: corpus по Capacitor/Flutter/React Native; нативная сборка/подпись/разрешения входят в метрики, если артефакт доступен.
- Rust GUI: corpus по egui/iced/slint/Dioxus/Leptos/Tauri; a11y/high-DPI/IME/лицензии/упаковка входят в метрики.
- Регрессионный suite: новый промпт/модель/правило не ухудшает метрики.
- Инвариант «нет находки без evidence»; self-audit на NoCowboy как release-артефакт.
- Release gate: аудит не проходит, если качество ниже целевого.

## Точки кода

- `packages/opencode/src/nocowboy/audit/metrics/*`
- `release-report.ts`, CI, `packaging/publish.sh`
- тесты метрик/гейта

## AC

- Каждый домен имеет corpus и целевые метрики.
- Регресс метрик блокирует релиз; тренд сохраняется.
- Self-audit включён в release-отчёт.
- Тесты на гейт и на инвариант evidence.

**Priority:** P1

**Version при импорте:** v1.27.0
