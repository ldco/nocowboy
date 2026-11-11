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
- 🔵 Docs final rewrite
  > > **Финальная задача релиза v1.27.0.** Выполняется строго последней: после всех implementation-тикетов
  > > и `docs-harness-benchmark`, когда код уже смержен. Документация описывает то, что реально сделано,
  > > а не то, что планировалось.
  >
  > ## Контекст
  >
  > В репозитории **537 markdown-файлов**: 307 feature-доков, reference, guides, ADR, archive, `README.md`, `AGENTS.md`,
  > package READMEs. Часть сгенерирована (`ROADMAP.md`, `CHANGELOG.md`, feature-доки), часть ручная. Уже есть
  > устаревшие ссылки, старые версии и противоречия; `docs/reference/competitive-analysis.md` — снимок 2026-06-24,
  > частично опровергнут кодом; `docs/что-такое-ноковбой.md` — исторический текст. Нет одного актуального
  > `WHY_NOCOWBOY` и нет README, отражающего 1.27.0.
  >
  > ## Что делает
  >
  > - **Инвентаризация и freshness-аудит после merge:** каждый `.md` классифицируется (canonical / reference / guide /
  >   feature / adr / historical / archive / generated), проверяется по коду; устаревшее переписывается или архивируется.
  > - **Один канонический `docs/README.md`** и обновлённые `PRINCIPLES.md`, `TAB_ARCHITECTURE.md`, reference/guides;
  >   дубли и противоречия убираются. Сгенерированные доки не правятся руками.
  > - **GitHub README:** лого из `logo/logo.svg` и `logo/favicon.svg`, badges, one-line pitch, install/quickstart,
  >   screenshots/GIF TUI, фичи 1.27.0, архитектура, docs links, license/fork lineage; русская версия `README.ru.md`.
  > - **WHY_NOCOWBOY** (`docs/WHY_NOCOWBOY.md` + `docs/ru/WHY_NOCOWBOY.ru.md`): зачем нужен NoCowboy и чем отличается
  >   **по коду**; честные слабые места; таблица сравнения с популярными харнессами (Codex, Claude Code, Cursor,
  >   Windsurf, Cline, Roo Code, Aider, OpenHands, Traycer, Kilo Code, Continue, Goose, Zed, Copilot CLI, Gemini CLI);
  >   у каждого утверждения — code anchor; у конкурентов — источник и дата; результаты — из `docs-harness-benchmark`.
  > - **Документирование 1.27.0:** все реально сделанные домены/паки/гейты/метрики/ограничения и unchecked-зоны
  >   попадают в release notes и docs; никаких обещаний без доказательств.
  > - **Гейт:** ссылки, code anchors, версии, «as of» даты, `docs:check`; `verified` / `public claim` / `unknown`.
  >
  > ## Точки кода
  >
  > - `docs/**`, `README.md`, `README.ru.md`, `AGENTS.md`, `packages/*/README.md`
  > - `docs/WHY_NOCOWBOY.md`, `docs/ru/WHY_NOCOWBOY.ru.md`
  > - `docs/reference/competitive-analysis.md`, `docs/что-такое-ноковбой.md` (supersede/merge)
  > - `scripts/generate-docs.ts`, `scripts/generate-feature-docs.ts`, `docs:check`
  > - лого: `logo/logo.svg`, `logo/favicon.svg`
  >
  > ## AC
  >
  > - Задача выполнена последней: код 1.27.0 и бенчмарк уже в транке; документы соответствуют реальному коду.
  > - Все 537 доков классифицированы; устаревшее переписано/архивировано; дублей и противоречий нет.
  > - README с лого, install/quickstart, скриншотами и русской версией; установка проверена.
  > - WHY с code anchors, источниками, датой, честными слабыми местами и таблицей популярных харнессов; ссылка на бенчмарк.
  > - Сгенерированные доки не правятся руками; `docs:check` зелёный.
  > - Release notes 1.27.0 перечисляют реально сделанное, ограничения и unchecked-зоны; непроверенных обещаний нет.
  >
  > **Priority:** P1
  >
  > **Приказ:** последняя задача v1.27.0 (после всех implementation + benchmark).
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/docs-final-rewrite.md
  `verify:file README.ru.md`
  `verify:file docs/ru/WHY_NOCOWBOY.ru.md`
  `verify:file docs/features/docs-final-rewrite.md`
  `verify:cmd bun run docs:check`

---
