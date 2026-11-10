# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.27.0

- ⬜ Audit market report
  > > Релиз v1.27.0. Финальный отчёт, который не стыдно опубликовать.
  >
  > ## Контекст
  >
  > Текущий отчёт — инженерный список. Для «лучшего на рынке» нужен отчёт, который читает человек:
  > executive summary, риск, домены, evidence, стоимость, unchecked-зоны, тренд.
  >
  > ## Что делает
  >
  > - `docs/audit/<date>-project-audit.md`: executive summary, risk score, per-domain (ui/ux, design, security, legal/152-ФЗ, api, db, devops/infra, deps, perf, code-quality, **RISE по профилям** (web, CLI/TUI, MCP, library), per-StackPack (язык/фреймворк, включая PM4/Tauri/Phoenix/NoCowboy/Capacitor/Flutter/React Native/Rust GUI), **MCP hygiene**, confirmed/hypothesis/unchecked, evidence, repro, cost/latency, trend.
  > - JSON/SARIF-сайдкар; publishable artifact.
  > - Честные «unchecked» секции; никаких «clean», если домен не запускался.
  > - Сравнение с прошлым прогоном.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/report.ts`, `release-report.ts`
  > - docs-шаблон
  >
  > ## AC
  >
  > - Отчёт содержит executive summary и risk score.
  > - Все домены и unchecked-зоны видимы; числа сходятся с прогоном.
  > - JSON/SARIF генерируется; отчёт воспроизводим.
  > - Тест на секции и на честный unchecked.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-market-report.md
- 🔵 Audit quality gate
  > > Релиз v1.27.0. «Лучший аудит» — это измеренное качество, а не маркетинг.
  >
  > ## Контекст
  >
  > Метрики DER/ADR/FPSR и precision есть, но нет релизного гейта качества самого аудита. Без него домены
  > можно объявить готовыми, не доказав, что они не шумят.
  >
  > ## Что делает
  >
  > - Per-domain corpus (clean + defect) и целевые FPSR/DER/ADR: security (ASVS/CWE), legal (152-ФЗ), devops (инструменты), ui/ux, design, api/db, deps, perf, code-quality.
  > - Per-StackPack corpus: каждый поддержанный фреймворк (Next.js, SvelteKit, Nuxt, Express/Fastify/Nest/Hono/Koa, FastAPI, Go, Rust, Tauri, Phoenix, Spring, Laravel, Laravel Octane, Symfony, RoadRunner, FrankenPHP, Swoole, Rails, .NET) имеет clean/defect кейсы и метрики.
  > - RISE/PM4/NoCowboy: corpus по столпам, PM4-профилю и профилю харнесса (CLI/TUI, MCP, library/SDK, web UI); нативные гейты обоих проектов входят в метрики.
  > - Mobile: corpus по Capacitor/Flutter/React Native; нативная сборка/подпись/разрешения входят в метрики, если артефакт доступен.
  > - Rust GUI: corpus по egui/iced/slint/Dioxus/Leptos/Tauri; a11y/high-DPI/IME/лицензии/упаковка входят в метрики.
  > - Регрессионный suite: новый промпт/модель/правило не ухудшает метрики.
  > - Инвариант «нет находки без evidence»; self-audit на NoCowboy как release-артефакт.
  > - Release gate: аудит не проходит, если качество ниже целевого.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/metrics/*`
  > - `release-report.ts`, CI, `packaging/publish.sh`
  > - тесты метрик/гейта
  >
  > ## AC
  >
  > - Каждый домен имеет corpus и целевые метрики.
  > - Регресс метрик блокирует релиз; тренд сохраняется.
  > - Self-audit включён в release-отчёт.
  > - Тесты на гейт и на инвариант evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-quality-gate.md
  `verify:file packages/opencode/src/nocowboy/audit/quality-gate/index.ts`
  `verify:file docs/features/audit-quality-gate.md`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/audit/quality-gate/`
  `verify:cmd cd packages/opencode && bun run audit:quality-gate --no-gate`
  `verify:typecheck`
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
- ⬜ Audit terminology
  > > Релиз v1.27.0. Устаканить словарь: `review`, `merge-gate`, `completion-audit`, `project-audit`, `scan`, `verify`. Сейчас одно слово «audit» означает и 0-LLM скан, и релизный гейт, и кнопку, а `in_review` исторически означал «смержено, ждёт audit #2».
  >
  > ## Контекст
  >
  > В коде и UI смешаны четыре разных вещи:
  >
  > - `audit #1` — детерминированный per-merge гейт (0 LLM);
  > - `audit #2` — детерминированный whole-roadmap гейт (0 LLM), промоутит `merged → done`;
  > - «Full audit» / `/audit` — кнопка, сейчас тоже детерминированный скан (0 LLM);
  > - `review` — LLM-ревью агентом, но в разных местах это и item-review, и `/local-review` diff, и `worktree review` (отметка статуса), и ревью после фикса.
  >
  > Плюс историческая ловушка: `status.ts:44` — «Legacy "review" meant merged work awaiting audit #2». Сейчас `in_review` = reviewer ещё проверяет (до merge), `merged` = код в trunk, ждёт audit #2.
  >
  > **Короткая формула:**
  > - `item-review` — LLM **до** merge, item против AC;
  > - `merge-gate` — **0 LLM после** merge, changed files + one-hop;
  > - `batch-review` — **LLM** после merge батча (или на integration branch до trunk), combined diff + interaction zone + shared contracts;
  > - `completion-audit` — **0 LLM**, **весь roadmap**, агрегирует `batch-review` verdicts, промоутит `merged → done`;
  > - `project-audit` — **agent/scan**, **весь проект**, ad-hoc по кнопке, ничего не промоутит;
  > - `diff-review` — LLM, только diff, advisory.
  >
  > ## Канонический словарь
  >
  > | Термин | LLM | Когда | Scope | Следствие | Артефакт |
  > |---|---:|---|---|---|---|
  > | **item-review** | да | до merge, в worktree item'а | item против AC/spec | APPROVED / REJECTED; без правок кода | вердикт reviewer в чате/review trail |
  > | **merge-gate** (бывш. audit #1) | **0** | при merge | changed files + one-hop; post-merge level-A verify + merge integrity | merge/merged разрешён или отклонён | запись в review trail; без отдельного отчёта |
  > | **batch-review** | **да** | после merge батча (или на integration branch до trunk) | combined diff батча + one-hop interaction zone + shared contracts (types/API/DB/i18n/permissions) | блокирует следующий батч/merge; re-open затронутых item'ов | вердикт reviewer + findings |
  > | **completion-audit** (бывш. audit #2) | **0** | когда roadmap-прогон исчерпан | все merged/done фичи + full scan + `batch-review` verdicts | `merged → done` или возврат в `in_progress`; single-flight | `docs/audit/<date>-completion-audit.md` (+ sidecars) |
  > | **project-audit** (кнопка) | да (Codex-level), сейчас 0 | в любой момент, ad-hoc | весь проект на текущем HEAD | ничего не промоутит; findings → triage | `docs/audit/<date>-project-audit.md` (+ JSON/SARIF) |
  > | **diff-review** (`/local-review`) | да | в любой момент | diff ветки / uncommitted | advisory; не гейт; фикс — отдельный шаг | ревью в чате; без файла |
  > | **scan** | **0** | перед агентом/по запросу | правила, graph, packs, assets | findings/coverage | отчёт скана |
  > | **verify** / **test** | **0** | перед merge и в completion-audit | тесты, typecheck, lint, verify-директивы | pass/fail | вывод команд |
  >
  > **Инварианты:**
  > 1. Слово `audit` не применяется к 0-LLM прогону. 0-LLM — это `scan`/`verify`/`merge-gate`/`completion-audit` (гейт), но не «аудит».
  > 2. `review` — только LLM-ревью. `worktree review` — это не ревью, а смена статуса `in_review`; в UI называть «item review started».
  > 3. `completion-audit` не запускается на каждую фичу: только когда `merged > 0`, `inReview = 0`, `inProgress = 0`, `ready = 0` (или preflight/boundary).
  > 4. `project-audit` не меняет roadmap; `completion-audit` — единственный, кто промоутит в `done`.
  > 5. `completion-audit` **не делает новый LLM-проход**: семантику батча даёт `batch-review`; полный LLM-аудит — `project-audit`.
  > 5. `merge-gate` не является LLM-ревью. После merge **item'а** LLM-ревью нет; `batch-review` — LLM после **батча**, не после каждого item.
  >
  > ## Статусы roadmap
  >
  > | Статус | Значение | Кто переводит |
  > |---|---|---|
  > | `in_progress` | item в работе | worker/conductor |
  > | `in_review` | **item-review** идёт (reviewer, до merge) | `worktree review` |
  > | `merged` | код в trunk, **ждёт completion-audit** | harness finish |
  > | `done` | completion-audit прошёл | только completion-audit |
  >
  > Не называть `merged` «reviewed»: ревью было до merge, а `merged` ждёт именно completion-audit.
  >
  > ## Переименования
  >
  > | Где | Сейчас | Канон |
  > |---|---|---|
  > | CLI | `audit full` (0-LLM) | `scan full` |
  > | CLI | `audit` (agent, после Codex-level) | `project-audit` |
  > | CLI | `roadmap-audit` | `completion-audit` |
  > | TUI | `audit.full` / «Full audit» | `project.audit` / «Project audit» |
  > | TUI | `session.roadmap` | без изменений («Finish roadmap») |
  > | Код/комментарии | `audit #1` | `merge-gate` |
  > | Код/комментарии | `audit #2` | `completion-audit` |
  > | Документы | `audit full` как «аудит» | `scan` или `project-audit` — по смыслу |
  > | Отчёт | «Full audit report» | «Project audit report»; completion — «Completion audit report» |
  > | Путь отчёта | `docs/audit/<date>-audit.md` для обоих | `docs/audit/<date>-project-audit.md` и `docs/audit/<date>-completion-audit.md` (не перезаписывать друг друга) |
  > | `status.ts` legacy-текст | «review meant merged» | убрать/переписать: `merged` = awaiting completion-audit |
  >
  > `/local-review` и `/local-review-uncommitted` остаются, но в документации — `diff-review`.
  >
  > ## Что делает
  >
  > 1. Создать canonical `docs/reference/audit-terminology.md` (после docs-lifecycle) и сослаться из `AGENTS.md`.
  > 2. Переименовать CLI/TUI/отчёты по таблице; добавить алиасы только на один релиз, затем удалить (zero legacy: алиасы не остаются).
  > 3. Переписать комментарии/доки: `audit #1` → `merge-gate`, `audit #2` → `completion-audit`; убрать legacy-смысл `review`.
  > 4. Обновить `docs/backlog/1.27.0/audit-orchestrator.md`, `audit-codex-level.md`, `audit-release-acceptance.md` под словарь.
  > 5. Тесты: UI/CLI содержат канонические названия; `rg` по `audit #1|audit #2` в user-facing тексте = 0; `audit` не маркирует 0-LLM прогон.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — completion-audit
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — merge-gate (audit diff + level A + merge integrity)
  > - `packages/opencode/src/nocowboy/tool/worktree.ts` — `auditIfDrained`, statuses
  > - `packages/opencode/src/cli/cmd/audit.ts` — scan/audit split
  > - `packages/opencode/src/nocowboy/autopilot/command.ts` — `/audit`, `/roadmap-audit`
  > - `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx` — `audit.full`, `session.roadmap`
  > - `packages/opencode/src/nocowboy/roadmap/status.ts` — legacy `review` comment
  > - `docs/backlog/1.27.0/audit-codex-level.md`, `audit-orchestrator.md` — словарь
  >
  > ## AC
  >
  > - [ ] `docs/reference/audit-terminology.md` существует; словарь из §«Канонический словарь» зафиксирован; ссылка из `AGENTS.md`.
  > - [ ] CLI/TUI используют `scan` / `project-audit` / `completion-audit` / `merge-gate` / `item-review`; алиасы удалены после одного релиза.
  > - [ ] `audit` не используется для 0-LLM прогона; `scan`/`verify` — явно.
  > - [ ] `batch-review` определён и отделён от `item-review` / `merge-gate` / `completion-audit`; в UI/CLI нет смешения.
  > - [ ] `merged` описан как «ожидает completion-audit»; legacy-смысл `review` удалён.
  > - [ ] Отчёты: «Project audit report» vs «Completion audit report»; пути различаются (`-project-audit` / `-completion-audit`) и не перезаписывают друг друга; `merge-gate` не пишет отдельный отчёт.
  > - [ ] `rg -n "audit #1|audit #2"` в user-facing тексте/UI = 0; в коде — канонические имена.
  > - [ ] `audit-orchestrator.md`, `audit-codex-level.md`, `audit-release-acceptance.md` используют один словарь.
  > - [ ] Тесты на UI-лейблы/команды; `bun run typecheck` — зелёный.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > Source: docs/backlog/working/1.27.0/audit-terminology.md
- ⬜ Docs final rewrite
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

---
