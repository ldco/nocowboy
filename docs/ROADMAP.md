# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.6.1 — NUTAUSIK lives in the monorepo and ships inside the release binary; web search works for every model provider

- ⬜ NUTAUSIK serves only the tools that are used
  > Implemented 2026-10-27. Measured from ~/.local/share/nocowboy/nocowboy-dev.db: 6,859 nutausik calls across 71 distinct tools; top calls memory_add 1,701, handoff_save 912, handoff_load 572, task_done 470, task_start 412. The 12 stubs were spec/adapt (6), snippets (2), brain classify/publish (2), run (1) and the duplicate session_handoff (1). Deleted the modules that lost their only consumers (skills, stacks, brain, model routing, crypto, receipts, Turso sync, hooks, audit, sql.js adapter, graph, metrics, renar, risk, dead gate helpers) and five dependencies (pino, sql.js, execa, @libsql/client, @noble/*). The package is 37 source files / 4,735 lines (was 89 / 7,635); 22 test files / 290 tests (was 46 / 508). Typecheck and lint are clean. The embedded server reports 55 tools.
  > Audit #2 FAILED — re-opened for a fix: FAIL nutausik-purge, audit-contract-drift
  >   📌 Contract drift: tools, events, permissions, roadmap verify [v1.23.0]
  >     ✅ file packages/opencode/src/nocowboy/audit/rules/contract.ts
  >     ✅ file packages/opencode/src/nocowboy/audit/contract/typescript.ts
  >     ✅ file packages/opencode/src/nocowboy/audit
  `verify:test packages/opencode/test/nocowboy/nutausik-surface.test.ts`
  `verify:file packages/nutausik/src/mcp/tools.ts`
  `verify:file docs/features/nutausik-purge.md`
  `verify:file docs/releases/1.6.1.md`

---

## v1.23.0

- ⬜ Findings → roadmap, ratchet и команда /audit
  > ## Контекст
  >
  > Аудит бесполезен, если его находки не становятся работой и не мешают
  > регрессу. В проекте уже есть две сильные модели: `roadmap/backlog-import.ts`
  > (тикет → roadmap) и `scripts/quality-ratchet.ts` (baseline, «только вниз»).
  > Нужно соединить их с аудитом: confirmed-находка создаёт тикет, а новая
  > находка того же класса блокирует merge.
  >
  > Отдельно фиксируем проблему дублирования: roadmap — источник истины для
  > продуктовой работы; NUTAUSIK task — исполнение конкретного item, а не
  > параллельная доска.
  >
  > ## Что делает
  >
  > - Confirmed-находки создают roadmap item / backlog-doc с repro и severity.
  > - Ratchet: baseline, новые находки блокируют merge, старые не растут.
  > - Команда `/audit` и CLI `nocowboy audit` с режимами `full | diff | rules |
  >   report`; `--language <lang>` фильтрует прогон, отчёт группируется по языкам.
  > - Findings дедуплицируются между прогонами по stable id.
  > - E2E: дефект → находка → item → фикс → находка исчезла.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/backlog-import.ts` — импорт тикетов.
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — аудит и remediation.
  > - `packages/opencode/src/nocowboy/roadmap/remediation.ts` — план исправления.
  > - `packages/opencode/src/nocowboy/audit/baseline.ts`, `ratchet.ts` — ratchet.
  > - `packages/opencode/src/nocowboy/cli/cmd/audit.ts` — CLI.
  > - `packages/opencode/src/nocowboy/commands.ts` — регистрация команды.
  > - `.nocowboy/command/audit.md` — слэш-команда.
  > - `packages/opencode/test/nocowboy/audit/workflow/` — E2E.
  >
  > ## AC
  >
  > - Confirmed-находка создаёт roadmap item / backlog-doc с repro и severity
  >   (тест на фикстуре) (critical).
  > - Ratchet блокирует новые находки и не даёт расти старым (тест).
  > - `/audit` и `nocowboy audit full|diff|rules|report` работают (CLI-тест).
  > - `nocowboy audit report --language py` фильтрует; отчёт группирует находки по
  >   языкам; языки без правил явно перечислены в покрытии.
  > - Findings дедуплицируются между прогонами по stable id (тест).
  > - E2E: дефект → находка → item → фикс → находка исчезла.
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-workflow.md
- 🔵 Единый источник истины: roadmap item ↔ NUTAUSIK task, без второй доски
  > ## Контекст
  >
  > В проекте две системы описывают одну и ту же работу и не связаны машинно:
  >
  > - `docs/backlog/<release>/*.md` → `docs/roadmap.json` → worktree → `worktree
  >   finish` → `roadmap_audit` → `done`;
  > - NUTAUSIK task: `task_start` (QG-0), `task_done` (QG-2), plan, logs, cost,
  >   память.
  >
  > Из-за отсутствия связи появились: ручное создание 11 NUTAUSIK-задач вместо
  > тикетов бэклога (инцидент 2026-11-06), два параллельных статуса «сделано»,
  > невозможность QG-0 отказать задаче без roadmap-контекста и невидимость
  > task-evidence для `roadmap_audit`. Зафиксировано в NUTAUSIK memory #571.
  >
  > Это не косметика: пока связь не машинная, дублирование вернётся при каждом
  > релизе и будет обходить аудит.
  >
  > ## Что делает
  >
  > - `feature_id` у NUTAUSIK task — slug roadmap-фичи; `kind`:
  >   `product` | `internal` | `research`.
  > - QG-0: `task_start` для `product` без существующего `feature_id` в
  >   `docs/roadmap.json` отказывает с внятной ошибкой. `internal`/`research`
  >   разрешены без версии и не участвуют в roadmap-промоушене.
  > - Автосоздание: старт roadmap item (`worktree start`, autopilot dispatch)
  >   создаёт ровно один связанный task; повторный вызов идемпотентен и возвращает
  >   существующий.
  > - Проекция статусов: roadmap — источник истины, task — исполнение.
  >   `task_done` не переводит фичу в `done`; это делают только merge и audit #2.
  > - Детектор дрейфа: roadmap `in_progress` без активного task; task `done` без
  >   merge; два task на одну фичу — находки, связаны с `audit-contract-drift`.
  > - Миграция: существующие task без `feature_id` получают `kind: internal`
  >   (без потери данных и без ретро-привязки).
  > - CLI/MCP: `nocowboy roadmap work <id>` и `task_start(feature=<slug>)` создают
  >   или переиспользуют связь.
  >
  > ## Точки кода
  >
  > - `packages/nutausik/src/types/index.ts` — поля task.
  > - `packages/nutausik/src/backend/migrations/index.ts`, `backend/crud.ts` —
  >   схема, миграции и `task_start`/`task_done`.
  > - `packages/nutausik/src/mcp/tools.ts` — MCP-схема `task_start`.
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — старт item.
  > - `packages/opencode/src/nocowboy/roadmap/worktree-runner.ts` — dispatch.
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — авторитет `done`.
  > - `packages/opencode/src/nocowboy/roadmap/backlog-import.ts` — вход тикетов.
  > - `packages/opencode/src/nocowboy/nutausik-client.ts`,
  >   `nutausik-auto-wire.ts` — мост.
  > - `packages/opencode/src/nocowboy/cli/cmd/roadmap.ts` — `roadmap work`.
  > - `packages/opencode/src/nocowboy/audit/rules/contract.ts` — детектор дрейфа.
  > - `packages/opencode/test/nocowboy/roadmap/`, `packages/nutausik/test/` — тесты.
  >
  > ## AC
  >
  > - `feature_id` и `kind` есть в схеме NUTAUSIK, миграция идемпотентна и не теряет
  >   данные (critical).
  > - `task_start` отказывает `product`-задаче без существующего `feature_id` в
  >   `docs/roadmap.json`; `internal` разрешён (тест QG-0).
  > - Старт roadmap item создаёт ровно один связанный task; повторный вызов
  >   возвращает существующий, дубликата нет (critical).
  > - `task_done` не переводит roadmap item в `done`; финальный статус даёт только
  >   merge + audit #2 (тест проекции).
  > - Детектор дрейфа ловит: `in_progress` без активного task, task `done` без
  >   merge, два task на одну фичу (фикстуры).
  > - Старые task без `feature_id` становятся `internal`; ни одна запись не
  >   удалена (миграционный тест).
  > - `nocowboy roadmap work <id>` и `task_start(feature=<slug>)` идемпотентны
  >   (CLI/MCP-тест).
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/unify-roadmap-nutausik-task-link.md
  `verify:test packages/opencode/test/nocowboy/roadmap/roadmap-task-link.test.ts`
  `verify:cmd bun run --cwd packages/nutausik test --run tests/unit/backend/task-link.test.ts`
  `verify:file packages/nutausik/src/service/task-link.ts`
  `verify:file packages/nutausik/src/backend/migrations/index.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/task-link.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/task-drift.ts`
  `verify:file docs/features/unify-roadmap-nutausik-task-link.md`
- ⬜ Contract drift: tools, events, permissions, roadmap verify
  > ## Контекст
  >
  > RENAR Rule 2: код не является источником истины — при расхождении выигрывает
  > контракт. Сейчас расхождения нигде не проверяются: tool может существовать без
  > permission-записи, event — без подписчика, команда — без файла, а merged
  > roadmap-item может иметь `verify: []` и всё равно стать `done` (инцидент
  > 2026-11-06).
  >
  > Это самый дешёвый класс детерминированных находок с прямым влиянием на
  > реальные баги, поэтому он входит в P0.
  >
  > Контракты есть в любом языке: package manifests, route/handler registries, DI
  > и ORM. TS-реестры — один адаптер, а не модель.
  >
  > ## Что делает
  >
  > - `tool ↔ handler ↔ permission`: каждый зарегистрированный tool имеет
  >   permission-запись и обработчик, и наоборот.
  > - `event emit ↔ subscriber`: emit без подписчика и подписчик без emit — находки
  >   с allowlist и обоснованием.
  > - `command/skill registry`: запись без файла и файл без записи.
  > - `roadmap verify runnable`: verify-директива обязана быть непустой и указывать
  >   на существующую команду/скрипт; `verify: []` у merged item — находка.
  > - Per-language adapters: manifests (`package.json`, `pyproject.toml`, `go.mod`,
  >   `Cargo.toml`, `pom.xml`/`build.gradle`, `composer.json`, `Gemfile`,
  >   `*.csproj`), route/handler registries, DI/ORM.
  > - TS-правила `tool ↔ handler ↔ permission` остаются одним из адаптеров.
  > - Allowlist только с обязательным обоснованием в файле.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/tool/registry.ts` — реестр инструментов.
  > - `packages/opencode/src/nocowboy/permission/rule.ts` — permission-правила.
  > - `packages/opencode/src/bus/bus-event.ts` — определения событий.
  > - `packages/opencode/src/nocowboy/commands.ts`, `skills/builtin.ts` — реестры.
  > - `packages/opencode/src/nocowboy/roadmap/verify.ts` — проверка verify.
  > - `scripts/verify-roadmap.ts`, `scripts/lib/roadmap-types.ts` — формат и запуск.
  > - `packages/opencode/src/nocowboy/audit/rules/contract.ts` — правила.
  > - `packages/opencode/src/nocowboy/audit/languages/` — per-language adapters.
  > - `packages/opencode/test/nocowboy/audit/contract/` — фикстуры.
  >
  > ## AC
  >
  > - Tool без permission и permission без tool дают находки; полный реестр — ноль
  >   (critical).
  > - Event emit без subscriber и subscriber без emit дают находки с allowlist.
  > - Roadmap verify: merged item с `verify: []` — находка; verify с
  >   несуществующей командой/скриптом — находка; runnable verify — чисто
  >   (critical).
  > - Дыра 2026-11-06 воспроизведена фикстурой (merged item + `verify: []`) и
  >   ловится.
  > - Command/skill registry: запись без файла и файл без записи — находки.
  > - Python-фикстура (FastAPI route без схемы) и Go-фикстура (handler не
  >   зарегистрирован) дают находки через adapter; TS-правила проходят прежние
  >   тесты.
  > - Каждое правило покрыто фикстурой drift/clean.
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-contract-drift.md
  > Audit #2 FAILED — re-opened for a fix: FAIL nutausik-purge, audit-contract-drift
  >   📌 Contract drift: tools, events, permissions, roadmap verify [v1.23.0]
  >     ✅ file packages/opencode/src/nocowboy/audit/rules/contract.ts
  >     ✅ file packages/opencode/src/nocowboy/audit/contract/typescript.ts
  >     ✅ file packages/opencode/src/nocowboy/audit
  `verify:test packages/opencode/test/nocowboy/audit/contract/contract.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/contract.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/typescript.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/roadmap.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/python.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/go.ts`
  `verify:file scripts/contract-audit.ts`
  `verify:file docs/features/audit-contract-drift.md`

---
