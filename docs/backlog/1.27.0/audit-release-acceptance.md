# Audit release acceptance

> Релиз v1.27.0. Приёмка полной функции, а не заявление о ней.

## Контекст

1.27.0 обязан закрыть исходную задачу: кнопка полного аудита любого проекта в харнессе, реальные находки
по всем фронтам, отчёт в `docs/audit/`. Без отдельной приёмки релиз расползётся на «почти готово».

## Что делает

- Фиксирует release-level чеклист: все домены (ui/ux, design, security, legal/152-ФЗ, api, db, devops/infra, deps, perf, code-quality, docs/config) реализованы и имеют corpus/метрики.
- Фиксирует StackPack-матрицу: Tier 0 (PuppetMaster: Node 26, SvelteKit 2/Svelte 5, SQLite/libSQL, Postgres planned, Drizzle, Traefik, Docker, Ansible; Rust/Tauri; Elixir/Phoenix; Python/FastAPI), Tier 1 (JS/TS, Python, Go, Rust, JVM, PHP, Ruby, .NET), Tier 2 (расширение разработчиком). Mobile-матрица: Capacitor (PM4/PWA shell), Flutter, React Native. Неподдержанный стек — явно unchecked, не clean.
- Кнопка/`/audit` работает в любой момент и после roadmap finish; отчёт пишется в `docs/audit/`.
- Evidence-инвариант: confirmed без evidence/repro не существует; unchecked не выдаётся за clean.
- Прогон на двух эталонных проектах (TS-приложение и Python/Go-сервис) + self-audit NoCowboy.
- Формулировка «лучший» допускается только с приложенными метриками FPSR/DER/ADR и сравнением; иначе — «полный по покрытию, измеренный по качеству».

## Точки кода

- `docs/audit/` (артефакты)
- тестовый harness эталонных проектов
- release notes / `docs/features/`

## AC

- Чеклист всех доменов зелёный; ни один домен не «silent unchecked», включая legal/152-ФЗ, code-quality, RISE и infra (nginx/traefik/k8s/terraform).
- PM4-профиль проходит нативные гейты; RISE-домен применяется ко всем проектам; мёртвых MCP нет.
- NoCowboy self-audit: профиль харнесса (CLI/TUI, MCP, library/SDK, web UI) прогоняется на самом репозитории и входит в отчёт/приёмку.
- Mobile-матрица пройдена: Capacitor/Flutter/React Native детектируются, имеют bad/good и corpus; нативная сборка без артефакта — unchecked.
- StackPack-матрица пройдена; каждый поддержанный фреймворк имеет detection + bad/good + corpus.
- Кнопка и автозапуск после roadmap работают; отчёт в `docs/audit/`.
- Два эталонных проекта + self-audit прогнаны; отчёты приложены.
- Метрики качества приложены; «лучший» либо доказан, либо не заявляется.
- Release notes честно перечисляют ограничения и unchecked-зоны.

**Priority:** P1

**Version при импорте:** v1.27.0
