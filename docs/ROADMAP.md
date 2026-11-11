# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.27.0

- ⬜ Audit release acceptance
  > > Релиз v1.27.0. Приёмка полной функции, а не заявление о ней.
  >
  > ## Контекст
  >
  > 1.27.0 обязан закрыть исходную задачу: кнопка полного аудита любого проекта в харнессе, реальные находки
  > по всем фронтам, отчёт в `docs/audit/`. Без отдельной приёмки релиз расползётся на «почти готово».
  >
  > **Зависимость:** 1.27.0 не самодостаточен. Audit-substrate из 1.26.0 — `audit-context-engine`, `audit-semantic-live-agent`, `audit-semantic-live-verifier`, `audit-semantic-corpus` — должен быть в trunk до приёмки. Без него 1.27.0 даёт домены/паки/оркестратор поверх детерминированного скана, но **не** Codex/Claude-level аудит.
  >
  > ## Что делает
  >
  > - Фиксирует release-level чеклист: все домены (ui/ux, design, security, legal/152-ФЗ, api, db, devops/infra, deps, perf, code-quality, docs/config) реализованы и имеют corpus/метрики.
  > - Фиксирует модель ProjectProfile + StackPack: **профили** PuppetMaster (web + Capacitor + Node/SQLite/Postgres/Traefik/Docker/Ansible) и NoCowboy (Bun/TS + Solid/OpenTUI + Effect + MCP + SQLite/libSQL + tree-sitter/Qdrant + OTel); **каталог паков** (Web, Python, Go, Rust + Rust GUI (egui/iced/slint/Dioxus/Leptos/gpui/relm4), Desktop/Tauri, Mobile/Capacitor+Flutter+React Native, JVM, PHP (Laravel, Symfony, Laravel Octane, RoadRunner, FrankenPHP, Swoole), Ruby, .NET, Elixir/Phoenix); **расширение разработчиком**. Один проект использует много паков; один пак — многими. Неподдержанный пак — явно unchecked, не clean.
  > - `project-audit` (кнопка/`/audit`) работает в любой момент и на release; `completion-audit` (строго 0 LLM) — автозапуск после roadmap finish. Отчёты раздельные: `-project-audit.md` и `-completion-audit.md` в `docs/audit/`.
  > - Evidence-инвариант: confirmed без evidence/repro не существует; unchecked не выдаётся за clean.
  > - Прогон на двух эталонных проектах (TS-приложение и Python/Go-сервис) + self-audit NoCowboy.
  > - Формулировка «лучший» допускается только с приложенными метриками FPSR/DER/ADR и сравнением; иначе — «полный по покрытию, измеренный по качеству».
  >
  > ## Точки кода
  >
  > - `docs/audit/` (артефакты)
  > - тестовый harness эталонных проектов
  > - release notes / `docs/features/`
  >
  > ## AC
  >
  > - Чеклист всех доменов зелёный; ни один домен не «silent unchecked», включая legal/152-ФЗ, code-quality, RISE и infra (nginx/traefik/k8s/terraform).
  > - PM4-профиль проходит нативные гейты; RISE-домен применяется ко всем проектам; мёртвых MCP нет.
  > - NoCowboy self-audit: профиль харнесса (CLI/TUI, MCP, library/SDK, web UI) прогоняется на самом репозитории и входит в отчёт/приёмку.
  > - Mobile-матрица пройдена: Capacitor/Flutter/React Native детектируются, имеют bad/good и corpus; нативная сборка без артефакта — unchecked.
  > - Документация: **последняя задача** `docs-final-rewrite` выполнена после всех implementation-тикетов и `docs-harness-benchmark`; GitHub README с лого (`logo/logo.svg`); `WHY_NOCOWBOY` с code anchors и источниками; бенчмарк с raw-данными; `docs:check` зелёный; старых противоречий нет.
  > - StackPack-матрица пройдена; каждый поддержанный фреймворк имеет detection + bad/good + corpus.
  > - `project-audit` кнопка и `completion-audit` автозапуск (0 LLM) работают; отчёты раздельные в `docs/audit/`.
  > - Два эталонных проекта + self-audit прогнаны; отчёты приложены.
  > - Метрики качества приложены; «лучший» либо доказан, либо не заявляется.
  > - Release notes честно перечисляют ограничения и unchecked-зоны.
  > - README/WHY/бенчмарк не содержат непроверенных обещаний; каждая таблица имеет дату и источник.
  > - `docs-final-rewrite` — строго последний тикет релиза: он документирует фактически смерженный код 1.27.0, а не план.
  > - 1.26.0 audit substrate (context engine, live semantic agent, live verifier, semantic corpus) в trunk до приёмки 1.27.0; иначе релиз не принимается.
  > - `DOC-01`/`H-DOC-01` (canonical docs) в trunk: иначе RequirementsContext недостоверен.
  > - `audit-model-policy.md` и `audit-agent-sandbox.md` реализованы: модели/egress/бюджет и read-only/sandbox/prompt-injection.
  > - `config-single-source-of-truth.md` реализован: audit-модели берутся из единого authority, hardcoded per-agent fallback'ов нет.
  > - Заявление «Codex/Claude level» подтверждено corpus/benchmark-метриками; иначе формулировка — «полный по покрытию, измеренный по качеству».
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-release-acceptance.md
  `verify:file packages/opencode/src/nocowboy/audit/acceptance/index.ts`
  `verify:file docs/features/audit-release-acceptance.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/acceptance/release-acceptance.test.ts`
  `verify:typecheck`

---
