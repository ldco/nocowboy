# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.23.0

- 🔵 Проверка валидации на границах доверия
  > ## Контекст
  >
  > Входы HTTP, IPC, tool args и MCP приходят из недоверенной зоны. Схемы
  > валидации зависят от языка: zod/valibot (TS), pydantic (Python), validator
  > (Go), serde/validator (Rust), Spring Validation (Java), Laravel, Rails strong
  > params, ASP.NET model validation. Нет правила, которое требует валидацию на
  > каждой границе: новый handler легко добавить без проверки входа, и это не
  > заметит ни typecheck, ни текущий ratchet.
  >
  > Правило дешёвое и детерминированное, поэтому идёт в детерминированное ядро, а
  > не в LLM-слой.
  >
  > ## Что делает
  >
  > - Инвентаризация границ: HTTP routes, IPC, tool args, MCP input.
  > - Per-framework adapters: для каждого языка/фреймворка — свой способ
  >   обнаружить схему и точку валидации.
  > - Правило: вход без schema validation → находка с `file:line`.
  > - Понимание вложенных и частичных схем (не флагать валидный partial).
  > - Allowlist для исключений с обязательным обоснованием.
  > - Baseline, чтобы не падать на существующих границах.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/server/routes/` — HTTP-границы.
  > - `packages/opencode/src/nocowboy/tool/registry.ts` — схемы tool args.
  > - `packages/opencode/src/nocowboy/mcp/` — MCP-вход.
  > - `packages/opencode/src/nocowboy/audit/rules/boundary.ts` — правило.
  > - `packages/opencode/src/nocowboy/audit/languages/` — per-framework adapters.
  > - `packages/opencode/test/nocowboy/audit/boundary/` — фикстуры.
  >
  > ## AC
  >
  > - Фикстура HTTP/IPC/tool args без валидации даёт находку (critical).
  > - TS-фикстура (zod) и Python-фикстура (pydantic) дают/не дают находку
  >   симметрично (critical).
  > - Та же граница со схемой — чисто; allowlist исключает только с обоснованием.
  > - На существующих границах нет false positive сверх baseline.
  > - Фреймворк без адаптера даёт `unsupported-framework` в покрытии, а не тихий
  >   pass.
  > - Правило понимает вложенные и частичные схемы (тест).
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-boundary-validation.md
  `verify:test packages/opencode/test/nocowboy/audit/boundary/boundary.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/boundary.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/boundary/catalog.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/boundary/typescript.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/boundary/python.ts`
  `verify:file scripts/audit-boundary-allowlist.json`
  `verify:file scripts/audit-boundary-baseline.json`
  `verify:file docs/features/audit-boundary-validation.md`
- 🔵 Contract drift: tools, events, permissions, roadmap verify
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
  `verify:test packages/opencode/test/nocowboy/audit/contract/contract.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/contract.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/typescript.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/roadmap.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/python.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/go.ts`
  `verify:file scripts/contract-audit.ts`
  `verify:file docs/features/audit-contract-drift.md`
- ⬜ Семантический LLM-аудит по подсистемам на срезах графа
  > ## Контекст
  >
  > Traycer и подобные инструменты запускают LLM-агентов, которые заново читают
  > репозиторий: отсюда «иногда хорошо, иногда нет» и большой расход токенов. Наш
  > подход другой: детерминированное ядро уже знает структуру, LLM получает только
  > срез графа и ищет только то, что правилами не ловится — логику, гонки,
  > неверные условия, нарушенные инварианты.
  >
  > ## Что делает
  >
  > - Сборка входа агента: срез `knowledge-graph` (symbols/calls/imports) плюс
  >   детерминированные находки его зоны; файлы целиком не отправляются.
  > - Срез и промпт language-aware: язык, идиомы и типовые дефекты берутся из
  >   language pack; для `unknown` semantic-прогон не стартует и фиксируется в
  >   покрытии.
  > - Промпт-контракт: только semantic-классы дефектов, стиль и форматирование
  >   запрещены.
  > - Выход строго по схеме находки: `claim`, `evidence`, `repro`, `confidence`.
  > - Валидатор отбрасывает находки без evidence и `file:line`.
  > - Coverage ledger: какие подсистемы проверены, какие нет.
  > - Прогон по одной подсистеме даёт находки либо явный результат «чисто».
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/knowledge-graph/provider.ts` — срезы графа.
  > - `packages/opencode/src/nocowboy/knowledge-graph/ast.ts` — символы и вызовы.
  > - `packages/opencode/src/nocowboy/review/local-review.txt` — образец
  >   review-промпта.
  > - `packages/opencode/src/nocowboy/audit/semantic/prompt.ts` — промпт-контракт.
  > - `packages/opencode/src/nocowboy/audit/semantic/runner.ts` — сборка среза и
  >   запуск.
  > - `packages/opencode/src/nocowboy/audit/semantic/ledger.ts` — coverage ledger.
  > - `packages/opencode/src/nocowboy/audit/languages/` — language packs с
  >   идиомами и типовыми дефектами.
  > - `packages/opencode/test/nocowboy/audit/semantic/` — тесты.
  >
  > ## AC
  >
  > - Вход агента — срез графа плюс детерминированные находки зоны; тест сборки
  >   промпта не включает файлы целиком (critical).
  > - Валидатор отбрасывает находку без evidence, `file:line` или repro (тест).
  > - Coverage ledger перечисляет проверенные и непроверенные подсистемы.
  > - Промпт содержит `language` и идиомы из пака; тест фиксирует ключевые секции.
  > - Прогон на одной подсистеме даёт находки в схеме либо явный результат «чисто».
  > - Для `unknown` языка semantic-прогон помечается непроверенным, а не выдаёт
  >   «чисто» (тест).
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-semantic-subsystems.md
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
- ⬜ Единый источник истины: roadmap item ↔ NUTAUSIK task, без второй доски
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

---
