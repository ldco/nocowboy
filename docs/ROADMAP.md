# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.23.0

- 🔵 Правила unsafe-паттернов и утечек ресурсов
  > ## Контекст
  >
  > `scripts/quality-ratchet.ts` уже охраняет два класса дефектов: необъяснённый
  > пустой `catch` и рост `as any`. Это правильная модель (baseline, «только
  > вниз»), но два правила не покрывают реальные аварии: orphan MCP proxy жил
  > 1d10h, потому что spawn не имел idle exit; такие утечки и незавершённые
  > промисы детерминированно ловятся по AST.
  >
  > ## Что делает
  >
  > Расширяет ratchet до восьми правил:
  >
  > - non-null assertion (`value!`);
  > - floating promise (промис без `await`/`void`/`.catch`);
  > - unawaited async call;
  > - `process.exit` вне entrypoint;
  > - raw `child_process` вместо разрешённого seam;
  > - `spawn` без cleanup/kill;
  > - listener без `off`/`removeListener`;
  > - timer без `clearTimeout`/`clearInterval`.
  >
  > Каждое правило — отдельный matcher, baseline и запрет роста.
  >
  > ## Точки кода
  >
  > - `scripts/quality-ratchet.ts` — движок и реестр правил.
  > - `scripts/quality-baseline.json` — baseline.
  > - `packages/opencode/src/nocowboy/audit/rules/unsafe.ts` — AST-правила.
  > - `packages/opencode/src/nocowboy/mcp/lifecycle.ts` — эталон класса
  >   orphan-процесса.
  > - `packages/opencode/test/nocowboy/audit/unsafe/` — fail/pass фикстуры.
  >
  > ## AC
  >
  > - Каждое из восьми правил имеет fail- и pass-фикстуру (critical).
  > - Класс orphan MCP proxy: фикстура `spawn` без cleanup даёт находку с
  >   `file:line`, версия с cleanup — нет.
  > - Ratchet: рост baseline блокирует `exit 1`, уменьшение обновляет baseline.
  > - Существующие `empty catch` и `as any` сохраняют поведение (регрессионный
  >   тест).
  > - На текущем дереве нет новых находок сверх baseline.
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-unsafe-leaks.md
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-unsafe-leaks, audit-contract-drift, audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >   📌 Self-application: аудит на самом NoCowboy как release-артефакт [v1.24.0]
  >     ✅ test packages/opencode/test/nocowboy
  `verify:test packages/opencode/test/nocowboy/audit/unsafe/unsafe.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/unsafe/quality-ratchet.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/unsafe.ts`
  `verify:file scripts/quality-ratchet.ts`
  `verify:file docs/features/audit-unsafe-leaks.md`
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
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-unsafe-leaks, audit-contract-drift, audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >   📌 Self-application: аудит на самом NoCowboy как release-артефакт [v1.24.0]
  >     ✅ test packages/opencode/test/nocowboy
  `verify:test packages/opencode/test/nocowboy/audit/contract/contract.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/contract.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/typescript.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/roadmap.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/python.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/go.ts`
  `verify:file scripts/contract-audit.ts`
  `verify:file docs/features/audit-contract-drift.md`
- ⬜ Детерминированные правила на knowledge-graph: циклы, слои, мёртвый код
  > ## Контекст
  >
  > `packages/opencode/src/nocowboy/knowledge-graph/` уже строит AST-граф:
  > `file`/`symbol` узлы, import-рёбра, call-рёбра с честной confidence
  > (`exact`/`heuristic`, ambiguous отбрасывается) и layer-правила. Это готовый
  > механизм видеть кодовую базу целиком без чтения в контекст, но сейчас на нём
  > работает только dashboard/impact, а не аудит.
  >
  > Тикет добавляет первый слой бесплатных детерминированных находок: они дают
  > полное покрытие репозитория и ноль токенов, LLM остаётся только семантика.
  >
  > Важно: tree-sitter в `@nocowboy/indexing` поддерживает ~40 расширений, но
  > структурированные definitions/call edges (`tree-sitter/ast.ts`) сейчас только
  > TS/JS/TSX. Языко-независимый аудит обязан признавать это явно, а не молча
  > пропускать файлы.
  >
  > ## Что делает
  >
  > - Правило `import-cycles`: циклы импортов по `buildImportGraph`.
  > - Правило `layer-violations`: импорт из UI в Data/API по
  >   `DEFAULT_LAYER_RULES` (`knowledge-graph/layers.ts`).
  > - Правило `dead-exports`: экспорт без входящих рёбер вне entrypoints allowlist.
  > - Правило `unreachable-symbols`: символ без достижимого пути от entrypoints;
  >   учитываются только call-рёбра `confidence=exact`, heuristic не является
  >   доказательством.
  > - AST-адаптер по языкам: `language → parse | definitions | calls`; для языка
  >   без structured AST аудит выдаёт `unsupported-language` и учитывает его в
  >   покрытии.
  > - Capability matrix языков (`language`, `parse`, `definitions`, `calls`,
  >   `confidence`) — единый источник для правил и отчёта.
  > - Baseline-файл для legacy-нарушений и сравнение «новых нет».
  > - Полный прогон по текущему репозиторию ≤ 60 секунд.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/knowledge-graph/ast.ts` — AST и call-рёбра.
  > - `packages/opencode/src/nocowboy/knowledge-graph/importer.ts` — import-граф.
  > - `packages/opencode/src/nocowboy/knowledge-graph/layers.ts` — layer-правила.
  > - `packages/opencode/src/nocowboy/knowledge-graph/provider.ts` — контракт графа.
  > - `packages/opencode/src/nocowboy/audit/rules/graph.ts` — новые правила.
  > - `packages/opencode/src/nocowboy/audit/baseline.ts` — baseline.
  > - `packages/nocowboy-indexing/src/tree-sitter/index.ts` — список расширений.
  > - `packages/nocowboy-indexing/src/tree-sitter/languageParser.ts` — карта
  >   языков/парсеров.
  > - `packages/nocowboy-indexing/src/tree-sitter/ast.ts` — definitions/calls
  >   (сейчас TS/JS/TSX).
  > - `packages/opencode/test/nocowboy/audit/graph/` — фикстуры и тесты.
  >
  > ## AC
  >
  > - Фикстура `A→B→A` даёт cycle-находку; на текущем дереве новых циклов сверх
  >   baseline нет (critical).
  > - Layer violation ловится на фикстуре `UI→Data`; реальные нарушения только из
  >   baseline (тест).
  > - Dead export: экспорт без входящих рёбер вне allowlist даёт находку,
  >   использованный экспорт не флагается (тест).
  > - Unreachable symbol: heuristic-ребро не создаёт находку, exact — создаёт
  >   (тест).
  > - Повторный прогон на неизменённом дереве даёт 0 новых находок; ratchet-тест.
  > - Capability matrix покрыта тестом: `ts`/`py`/`go`/`rs`/`c` присутствуют,
  >   `calls` отмечен только для TS/JS/TSX.
  > - Файл неподдержанного языка даёт находку `unsupported-language` или явную
  >   запись покрытия, а не молча пропускается (critical).
  > - Полный прогон ≤ 60s на текущем репозитории (замер в тесте).
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-graph-core-rules.md
  > Audit #2 FAILED at 2026-11-06T22:20:53.453Z: 📊 263/264 features passed (678/679 directives)
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >     ✅ test packages/opencode/test/nocowboy/audit/semantic/live.test.ts
  >   📌 Audit semantic live verifier [v1.26.0]
  >     ✅ file docs/features/audit-semantic-live-ve
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-unsafe-leaks, audit-contract-drift, audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >   📌 Self-application: аудит на самом NoCowboy как release-артефакт [v1.24.0]
  >     ✅ test packages/opencode/test/nocowboy
  `verify:test packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/capability.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/graph.ts`
  `verify:file packages/opencode/src/nocowboy/audit/capability.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline.ts`
  `verify:file scripts/audit-baseline.json`
  `verify:file scripts/graph-audit.ts`
  `verify:file docs/features/audit-graph-core-rules.md`

---

## v1.24.0

- ⬜ Self-application: аудит на самом NoCowboy как release-артефакт
  > ## Контекст
  > Baseline большой, precision не публикуется. Нет доказательства, что аудит полезен на себе, а не только на фикстурах.
  >
  > ## Что делает
  > - `audit full` на релизе; отчёт: находки по языкам/правилам, confirmed/hypothesis, shrink baseline, FP, найденные adversarial.
  > - Release artifact `docs/releases/<version>-audit.md`.
  > - Цель сокращения baseline и реальные исправленные дефекты (не только «приняли в baseline»).
  > - Публичный отчёт как часть релиза.
  >
  > ## Точки кода
  > - `audit/workflow.ts`, `scripts/audit-*.ts`, `docs/releases/`
  > - CI release job
  >
  > ## AC
  > - Отчёт генерируется и входит в релиз.
  > - Baseline сокращён на целевой процент.
  > - Минимум N реальных дефектов исправлено (не baseline).
  > - Отчёт воспроизводим одной командой.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.24.0
  >
  > ## Зависимости
  > `audit-ci-merge-gate`.
  >
  > Source: docs/backlog/working/1.24.0/audit-self-application-report.md
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >     ✅ test packages/opencode/test/nocowboy/audit/semantic/live.test.ts
  >   📌 Audit semantic live verifier [v1.26.0]
  >     ✅ file docs/features/audit-semantic-live-ve
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-unsafe-leaks, audit-contract-drift, audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >   📌 Self-application: аудит на самом NoCowboy как release-артефакт [v1.24.0]
  >     ✅ test packages/opencode/test/nocowboy
  `verify:test packages/opencode/test/nocowboy/audit/release-report.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/languages/matcher.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/release-report.ts`
  `verify:file scripts/audit-release-report.ts`
  `verify:file docs/releases/1.24.0-audit.md`
  `verify:file docs/features/audit-self-application-report.md`
  `verify:file scripts/audit-baseline.json`
  `verify:file scripts/audit-workflow-baseline.json`
  `verify:file scripts/audit-baseline-notes.json`

---

## v1.25.0 — Аудит-программа, финальная волна — полный self-application отчёт с adversarial-верификацией, release-budget scope и verifier wiring, god-files, import-cycles и non-code assets, MCP-гигиена, инкрементальный merge-gate и целостность merge-state

- ⬜ Audit dead code shrink continuation
  > ## Контекст
  >
  > После 1.24.0 baseline: graph 1359, workflow 1427 (бюджет 1493/1627 — уже зелёный с запасом).
  > Внутри 992 `graph/dead-exports` и 157 `graph/unreachable-symbols`, и оба правила — **hypothesis**, не blocking.
  > Отдельный «confidence calibration» не нужен: единственные hypothesis-находки — это и есть эти два правила.
  > Нужен следующий target и политика, а не research-проект.
  >
  > ## Что делает
  >
  > - Ставит новый target: start 1359/1427, shrink 10% → 1223/1284, с owner/reason/expires и планом
  >   «какие правила/пакеты дают больше всего записей и что делаем».
  > - Сокращает реальными исправлениями/повышением точности; публичный API не выпиливается.
  > - Фиксирует политику: graph dead-code остаётся hypothesis, пока у правила не измерен FP на corpus;
  >   в 1.25.0 ни одно graph-правило не поднимается до blocking.
  > - Release-отчёт печатает долю confirmed.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/graph.ts`
  > - `packages/opencode/src/nocowboy/audit/baseline-command.ts`
  > - `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`, `scripts/audit-baseline-notes.json`
  > - `packages/opencode/src/nocowboy/audit/shrink-report.ts`
  > - `packages/opencode/src/nocowboy/audit/release-report.ts`
  >
  > ## AC
  >
  > - Baseline уменьшен до нового target; числа до/после приложены.
  > - Каждая удалённая запись реально больше не возникает (нет prune живых находок).
  > - Публичный API не выпилен; каждое удаление обосновано.
  > - `audit:budget --release-version 1.25.0` проходит; тесты reachability не ослаблены.
  > - В отчёте есть доля confirmed; graph-правила не подняты до blocking.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-dead-code-shrink-continuation.md
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >     ✅ test packages/opencode/test/nocowboy/audit/semantic/live.test.ts
  >   📌 Audit semantic live verifier [v1.26.0]
  >     ✅ file docs/features/audit-semantic-live-ve
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-unsafe-leaks, audit-contract-drift, audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >   📌 Self-application: аудит на самом NoCowboy как release-артефакт [v1.24.0]
  >     ✅ test packages/opencode/test/nocowboy
  `verify:file docs/features/audit-dead-code-shrink-continuation.md`
  `verify:test packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts`
  `verify:cmd bun run audit:budget -- --release-version 1.25.0`
- ⬜ Audit import cycles self-reexport policy
  > ## Контекст
  >
  > В baseline 207 записей `graph/import-cycles`; release-отчёт печатает их как confirmed `imports itself`.
  > Проверка исходников: это **не** ложные срабатывания импортёра, а осознанный паттерн `export * as X from "."` / `from "./stem"` — 220 вхождений в src (`auth/index.ts`, `agent/agent.ts:572`, `bus/bus-event.ts:45`, `file/ripgrep.ts:481`). Правило `findImportCycles` (`rules/graph.ts:598-621`) честно видит self-loop и помечает его `confirmed/error`. Итог: 207 из 278 confirmed — шум, который топит реальный сигнал.
  >
  > ## Что делает
  >
  > - Фиксирует политику: self re-export — это namespace-конвенция, а не межмодульный цикл.
  > - Выносит self re-export в отдельное non-blocking правило `graph/self-reexport` (hypothesis/coverage), а `import-cycles` оставляет только циклам между модулями.
  > - Честно prunes 207 записей baseline с reason; настоящий цикл `A → B → A` по-прежнему флагается.
  > - Если решим убирать сам паттерн — это отдельный тикет; здесь только аудит.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/graph.ts` (`findImportCycles`, `GRAPH_RULE_IDS`)
  > - `packages/opencode/src/nocowboy/knowledge-graph/importer.ts`
  > - `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`
  > - `packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  >
  > ## AC
  >
  > - В `graph/import-cycles` больше нет self-записей; реальный `A → B → A` даёт ровно одну.
  > - Self re-export виден явно в отдельной секции/покрытии, не как blocking error.
  > - Baseline сокращён ровно на исчезнувшие 207 id (prune с reason), числа до/после приложены.
  > - В `docs/releases/<version>-audit.md` нет строк `imports itself`.
  > - Тесты: self re-export не цикл; настоящий цикл ловится.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-import-cycles-self-reexport-policy.md
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >     ✅ test packages/opencode/test/nocowboy/audit/semantic/live.test.ts
  >   📌 Audit semantic live verifier [v1.26.0]
  >     ✅ file docs/features/audit-semantic-live-ve
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-unsafe-leaks, audit-contract-drift, audit-graph-core-rules, audit-self-application-report, audit-dead-code-shrink-continuation, audit-import-cycles-self-reexport-policy
  >   📌 Self-application: аудит на самом NoCowboy как release-артефакт [v1.24.0]
  >     ✅ test packages/opencode/test/nocowboy
  `verify:file docs/features/audit-import-cycles-self-reexport-policy.md`
  `verify:test packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/release-report.test.ts`

---

## v1.26.5

- 🔵 Harness audit scope
  > > Релиз v1.26.5. Полный audit #2 — один раз в конце прогона. На dependency-границах — scoped-проверка только новых merge'ей, а не полный `--all` по всем 882 директивам.
  >
  > ## Контекст
  >
  > Текущий код уже не аудитит после каждого батча: `auditPending` (`session/goal.ts`) запускает audit #2 только когда `merged > 0`, `inReview = 0`, `inProgress = 0` и (`preflight || ready = 0`) — то есть в конце прогона или на dependency-границе (коммит `e1615c07d6`).
  >
  > Но каждый такой запуск — **полный** `verify-roadmap --all` по всем `done` + `merged`:
  > - ~571 с на 309 фичах / 882 директивах (handoff 1.25.0);
  > - 45–61 с — это только code-audit scan (`docs/features/audit-scope-noncode-assets.md`), не весь audit #2.
  >
  > При нескольких dependency-границах это несколько полных проходов. Плюс `roadmap_audit` отказывает при `in_progress`/`in_review` — правильно для полного прохода, но означает, что аудит нельзя запускать поверх незавершённых item'ов, и его нельзя «просто распараллелить» с воркерами.
  >
  > ## Что делает
  >
  > 1. **Full completion-audit — в конце прогона/релиза.** Проверяет все `done` + `merged`; **только он** промоутит `merged → done`.
  > 2. **Scoped audit на dependency-границе.** Проверяет только фичи, смерженные с прошлого аудита, плюс их объявленные/затронутые dependents (verify-директивы + one-hop). Scope детерминирован и записан в вердикт.
  > 3. **Scoped PASS не промоутит в `done`.** Это ранний сигнал и защита от регрессий; `done` всегда означает, что фичу покрыл полный sweep. Scoped FAIL возвращает/маршрутизирует затронутые фичи.
  > 4. **Отказ при `in_progress`/`in_review` сохраняется.** Пропущенные директивы перечисляются явно; PASS не выдаётся за полный.
  > 5. **Один вердикт на HEAD.** Повторный запуск на том же HEAD не создаёт второй параллельный аудит.
  > 6. **Метрики:** размер scope, длительность, число запусков — чтобы видеть стоимость границ.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/session/goal.ts` — `auditPending`, `auditAttemptNeeded`
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — `runIfDue`, scope merged-since-last
  > - `packages/opencode/src/nocowboy/tool/roadmap-audit.ts` — отказ/force, явные пропуски
  > - `packages/opencode/src/nocowboy/tool/worktree.ts` — `auditIfDrained`
  >
  > ## AC
  >
  > - [ ] Full sweep в конце прогона; только он промоутит `merged → done`.
  > - [ ] На dependency-границе scoped audit покрывает только merged-since-last + dependents; scope записан.
  > - [ ] Нет полного `--all` на каждой границе; замер показывает сокращение времени.
  > - [ ] `in_progress`/`in_review` по-прежнему отказ; пропущенные директивы явные.
  > - [ ] Один вердикт на HEAD; тесты на scope/full/promotion.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-slot-pool.md` — при `ready > 0` аудит не мешает старту новых item'ов.
  > - `harness-workspace-lease.md` — запись roadmap под общим trunk-мьютексом.
  > - `harness-item-metrics.md` — стоимость scope/полного аудита в сводке.
  > - 1.27.0 `audit-orchestrator.md` / `audit-terminology.md` — канон `completion-audit`; этот тикет — его scope-оптимизация, не дубль.
  >
  > Source: docs/backlog/working/1.26.5/harness-audit-scope.md
  `verify:test packages/opencode/test/nocowboy/roadmap-audit-scope.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/audit-scope.ts`
  `verify:file docs/features/harness-audit-scope.md`
- 🔵 Harness auto merge on PASS
  > > Релиз v1.26.5. APPROVED-вердикт ревьюера сам ставит item в merge-queue: между «ревью прошло» и «merge пошёл» нет хода модели.
  >
  > ## Контекст
  >
  > Сейчас approve и finish делает кондуктор отдельным ходом на каждый item. В батче из 4 это четыре последовательных хода модели после того, как все ревью уже закончились. По логам merge-команды занимают секунды (audit-diff ~26 с, level-A ~10 с, rebase ~0.1 с), а хвост «ревью → merge» — десятки минут. Харнесс уже владеет finish; ему не нужен ход модели, чтобы начать merge.
  >
  > ## Что делает
  >
  > 1. `review_verdict APPROVED` для текущего tree автоматически ставит item в глобальную merge-queue.
  > 2. `REJECTED` возвращает item тому же worker'у с findings; в очередь ничего не попадает.
  > 3. Merge-queue сериализует: rebase на текущий trunk, merge-gate, audit #1, fast-forward. Конфликт останавливает очередь, worktree сохраняется.
  > 4. Кондуктор получает событие только на conflict / audit failure / blocked; успешный merge — строка в отчёте, не отдельный ход.
  > 5. Stale verdict (tree изменился после ревью) по-прежнему отказывает; нужен re-review.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/tool/review_verdict.ts` — событие APPROVED
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finishQueue`, `finish`, проверка актуальности вердикта
  > - `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — очередь
  > - `packages/opencode/src/nocowboy/session/autopilot.ts` — события кондуктору
  >
  > ## AC
  >
  > - [ ] APPROVED для актуального tree → item merged без хода модели между вердиктом и merge.
  > - [ ] Порядок merge — порядок очереди; два item'а не мержатся одновременно.
  > - [ ] Stale verdict отклоняется; требуется re-review.
  > - [ ] Конфликт сохраняет worktree и перечисляет файлы; force-merge невозможен.
  > - [ ] Audit #1 выполняется; audit #2 остаётся финальным гейтом.
  > - [ ] Тесты: два APPROVED подряд мержатся; REJECTED не мержится; stale отклоняется.
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-item-pipeline.md` — вердикт приходит из per-item конвейера.
  > - `harness-merge-queue-default.md` — очередь должна быть путём по умолчанию.
  >
  > Source: docs/backlog/working/1.26.5/harness-auto-merge-on-pass.md
  `verify:test packages/opencode/test/nocowboy/auto-merge-on-pass.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/auto-merge.ts`
  `verify:file docs/features/harness-auto-merge-on-pass.md`
- 🔵 Harness batch touch map
  > > Релиз v1.26.5. Детерминированный precheck пересечений: два item'а, которые трогают одни файлы или one-hop соседей, не идут в параллель и не мержатся вслепую.
  >
  > ## Контекст
  >
  > `depends_on` гарантирует объявленную независимость, но не файловую. Два item'а без зависимости могут:
  > - менять один файл;
  > - менять один тип/route/schema/i18n-ключ/permission;
  > - менять символ и его one-hop импортёра.
  >
  > Per-item reviewer этого не видит, merge-gate проверяет mechanics + changed files, а LLM `audit-batch-review` появится только в 1.27.0. Дешёвый детерминированный precheck закрывает большую часть риска без LLM.
  >
  > ## Что делает
  >
  > 1. **На выборе батча:** для готовых item'ов собрать заявленную зону (файлы/подсистема из тикета, прошлый touch map); при пересечении взять один item, второй отложить или сериализовать.
  > 2. **После воркеров:** вычислить фактические changed paths каждого item'а + one-hop graph-соседей. При пересечении:
  >    - не мержить эти item'ы в одном параллельном окне;
  >    - записать `interaction surface` для 1.27.0 batch-review;
  >    - при необходимости переоткрыть один item с пометкой.
  > 3. **Причина всегда записана:** `no overlap`, `shared file`, `shared neighbor`, `declared dependency`.
  > 4. **Никакого LLM:** только git diff, graph и объявленные поля.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/session/autopilot.ts` — `batch()` / выбор item'ов
  > - `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — порядок и группировка
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — changed paths item'а
  > - graph-слой аудита (one-hop соседи)
  >
  > ## AC
  >
  > - [ ] Два item'а с общим changed file не мержатся конкурентно; они сериализуются или разводятся по разным окнам, причина записана.
  > - [ ] Пересечение one-hop ловится так же, как прямое.
  > - [ ] Disjoint item'ы сохраняют полную ширину W.
  > - [ ] Touch map детерминирован: одинаковое дерево → одинаковый результат; LLM не участвует.
  > - [ ] Результат отдаётся в 1.27.0 `batch-review` как interaction surface (единый источник, без дублирования эвристик).
  > - [ ] Тесты: shared file, shared one-hop, disjoint, declared dependency.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-merge-queue-default.md` — очередь — второй рубеж.
  > - `docs/backlog/1.27.0/audit-batch-review.md` — семантический разбор той же зоны.
  >
  > Source: docs/backlog/working/1.26.5/harness-batch-touch-map.md
  `verify:test packages/opencode/test/nocowboy/touch-map.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/touch-map.ts`
  `verify:file docs/features/harness-batch-touch-map.md`
- 🔵 Harness item metrics
  > > Релиз v1.26.5. Метрики по фазам каждого item'а: без них x5/x10 — вера, а не инженерия.
  >
  > ## Контекст
  >
  > В логах есть `elapsedMs` на каждую команду, но нет агрегата на item. Нельзя ответить:
  > - сколько занял worker, review, ожидание очереди, merge, audit;
  > - где простой — модель, провайдер, CPU, конфликт, рестарт;
  > - даёт ли ширина 8 ускорение или только троттлинг.
  >
  > По измерению одного батча: 4 item'а ≈ 1.5–2 ч, при этом git-команды merge — секунды (audit-diff ~26 с, level-A ~10 с, rebase ~0.1 с). Значит время уходит в ходы модели и ожидание, но это надо доказать на каждом прогоне.
  >
  > ## Что делает
  >
  > 1. Durable-запись на item: `claimed_at`, `worker_start/end`, `review_start/end`, `approve_at`, `merge_start/end`, `audit_at`, `status`, `attempt`, `blocked_reason`; токены — если доступны.
  > 2. Отсутствующая фаза пишется как `skipped`/`not_run`, а не как 0.
  > 3. Сводка на прогон: throughput (item/час), wall time, p50/p90 по фазам, топ-узкое место.
  > 4. CLI: `nocowboy roadmap metrics [--run <id>] [--json]`.
  > 5. Хранение переживает рестарт; ключ (run, item).
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/` — новый `metrics.ts` (или расширение audit/evidence)
  > - `packages/opencode/src/nocowboy/session/autopilot.ts` — события фаз
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — merge/audit
  > - CLI `packages/opencode/src/cli/cmd/roadmap.ts` (файл существует; добавить маршрут `metrics`)
  >
  > ## AC
  >
  > - [ ] У каждого item'а прогона есть все фазы; пропуски явные.
  > - [ ] CLI печатает throughput, wall time, p50/p90 по фазам и главное узкое место.
  > - [ ] Данные переживают рестарт и не путают item'ы между прогонами.
  > - [ ] `harness-width-8-benchmark.md` использует эти метрики; без метрик ширина не меняется.
  > - [ ] Нет PII/секретов в метриках.
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-width-8-benchmark.md` — основной потребитель.
  > - `harness-resource-governor.md` — метрики ожидания тяжёлых команд.
  >
  > Source: docs/backlog/working/1.26.5/harness-item-metrics.md
  `verify:test packages/opencode/test/nocowboy/roadmap/item-metrics.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/metrics.ts`
  `verify:file docs/features/harness-item-metrics.md`
- ⬜ Harness item pipeline
  > > Релиз v1.26.5. Ревьюер стартует по тикету сразу после его воркера, а не после всего батча. Батч остаётся единицей планирования, но не барьером ревью.
  >
  > ## Контекст
  >
  > История решения:
  >
  > - `0173a50a21` (25 окт) — параллельные изолированные батчи: один worktree и один worker на item, все worker-вызовы в одном сообщении, merge'ы сериализованы, roadmap-метаданные остаются в trunk, ветка несёт код + `docs/features/<id>.md`.
  > - `7b866770fd` (27 окт) — батч строится по `depends_on`; один item = один worker end to end.
  > - `autopilot.txt:234` — «Review the whole batch in ONE message»: это **инструкция диспетчеризации** (запустить всех ревьюеров одним сообщением), а не совместное интеграционное ревью. Каждый reviewer работает в своём worktree и не видит соседние ветки; его контракт — AC, тесты, `docs/features/<id>.md`, ограниченность диффа. Статус roadmap он не судит.
  >
  > Следствие: текущий барьер «весь батч → review» заставляет быстрый тикет ждать самого медленного воркера и **не даёт** межтикетной гарантии. Межтикетная защита — это `depends_on`, сериализованный rebase/merge, merge-queue (стек-верификация + бисекция), merge-gate, level-A verify и audit #2. Семантический batch-review — отдельный тикет 1.27.0 (`audit-batch-review.md`).
  >
  > ## Что делает
  >
  > 1. **Конвейер на item.** Харнесс владеет стадиями item: worker завершился → сразу `in_review` → reviewer этого item → `review_verdict` → при PASS approve + постановка в merge-queue → при FAIL резюм того же worker'а.
  > 2. **Кондуктор — только исключения.** Модель не опрашивает батч и не ждёт всех; она получает компактное событие: merged / rejected с findings / conflict / blocked.
  > 3. **Батч остаётся для выбора и лимита конкурентности.** `depends_on` и ширина W по-прежнему определяют, какие item'ы можно держать в полёте.
  > 4. **Ревьюер не становится интеграционным.** Тикет явно фиксирует: per-item review не заменяет `audit-batch-review` (1.27.0) и не отменяет merge-queue.
  > 5. **Бюджет ревью сохраняется.** PASS или fix + re-review, максимум два цикла; дальше `blocked` с точной находкой.
  >
  > **Порядок включения.** Только после `harness-merge-queue-default` + `harness-auto-merge-on-pass`. Если включить per-item pipeline раньше, single-item `finish` после merge соседа объявит stale review: `reviewed_tree` = B0+B, rebased tree = B0+A+B, и `finish` считает code drift устаревшим (проверено git-симуляцией). Очередь re-anchor'ит стек после верификации; без неё ранний вердикт станет невалидным.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/session/autopilot.ts` — состояние item'а, события кондуктору
  > - `packages/opencode/src/nocowboy/autopilot/autopilot.txt` — протокол: убрать барьер «весь батч → review», оставить per-item конвейер
  > - `packages/opencode/src/nocowboy/roadmap/worker-session.ts` — резюм worker/reviewer по `task_id`
  > - `packages/opencode/src/nocowboy/tool/worktree.ts` — `review`/`approve` в конвейере
  > - `packages/opencode/src/tool/review_verdict.ts` — вердикт привязан к текущему tree
  >
  > ## AC
  >
  > - [ ] Быстрый item A проходит review и merge, пока медленный item B ещё работает; A не ждёт B.
  > - [ ] Ревьюер по-прежнему работает в worktree item'а; `review_verdict` пишется против того же tree; approve без актуального вердикта отказывает.
  > - [ ] Тот же worker/reviewer резюмится по `task_id`; два цикла ревью сохранены.
  > - [ ] Кондуктор не опрашивает статусы; он получает событие и вмешивается только на исключении.
  > - [ ] В полёте не больше W item'ов; провайдер и локальные ресурсы ограничены.
  > - [ ] Контрактные тесты EN/RU промптов фиксируют отсутствие барьера и отсутствие «joint review» как интеграционной гарантии.
  > - [ ] Пайплайн не включается, пока merge-queue + auto-merge не зелёные; иначе тест на stale review падает.
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-auto-merge-on-pass.md` — PASS сразу ставит item в merge-queue.
  > - `harness-merge-queue-default.md` — настоящая межтикетная проверка стека.
  > - `harness-batch-touch-map.md` — дешёвый детерминированный precheck пересечений.
  > - `docs/backlog/1.27.0/audit-batch-review.md` — LLM-ревью объединённого диффа; не дублируется здесь.
  >
  > Source: docs/backlog/working/1.26.5/harness-item-pipeline.md
- ⬜ Harness merge queue default
  > > Релиз v1.26.5. Батч мержится через merge-queue: стек проверяется один раз, красный стек бисектится до виновника. Это и есть настоящая межтикетная проверка «не сломали ли друг друга».
  >
  > ## Контекст
  >
  > `merge-queue.ts` уже реализует стек-верификацию с бисекцией. Его собственный заголовок формулирует ровно ту проблему, о которой говорит пользователь:
  >
  > > «a failure tells nobody whether the broken item is the one just merged or a neighbour that only breaks when combined with it».
  >
  > Но путь по умолчанию (`worktree approve` → `finish` по одному) очередь не использует: `finishQueue` вызывается только из действия `worktree(action="queue")`. В итоге:
  > - межтикетная интеграция проверяется только постфактум (audit #2) или не проверяется;
  > - каждый merge re-runs verify отдельно (дороже);
  > - пункт «review the whole batch» ошибочно воспринимается как интеграционное ревью, которым он не является.
  >
  > Семантический LLM-ревью объединённого диффа остаётся в 1.27.0 (`audit-batch-review.md`). Здесь — детерминированный стек-гейт, который уже написан.
  >
  > ## Что делает
  >
  > 1. После накопления APPROVED item'ов харнесс вызывает `finishQueue` со всеми id в порядке roadmap.
  > 2. Очередь собирает rebase-стек и верифицирует его один раз. Verifier — реальные verify-директивы item'ов стека (или project verifier), а не пустой список: очередь принимает verifier инжектированным, и харнесс обязан передать доказательство.
  > 3. Зелёный стек — все ветки мержатся по порядку.
  > 4. Красный — префиксная бисекция: первый виновник изолируется как `FAIL <id>` с выводом верификатора; зелёный префикс мержится; оставшиеся перестековываются на новый trunk и проверяются снова.
  > 5. Конфликт останавливает очередь и сохраняет все worktree/ветки.
  > 6. Поведение per-item `finish` (audit #1, проверка вердикта, metadata-only re-anchor) сохраняется.
  > 7. Кондуктор не вызывает `finish` на каждый item.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — `runMergeQueue`, `bisectFailingPrefix`
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finishQueue`, `prepare`, `verify`, `merge`
  > - `packages/opencode/src/nocowboy/tool/worktree.ts` — `action="queue"`
  > - `packages/opencode/src/nocowboy/autopilot/autopilot.txt` — шаг merge: очередь, не per-item finish
  >
  > ## AC
  >
  > - [ ] Батч из N APPROVED мержится через очередь; стек-верификация выполняется один раз; N зелёных merge'ей.
  > - [ ] Verifier стека — реальные verify-директивы item'ов; пустой verifier запрещён и тестируется.
  > - [ ] Искусственная межтикетная поломка (A меняет контракт, B использует старый) валит стек; бисекция изолирует виновника; зелёный префикс мержится; `FAIL <id>` содержит доказательство.
  > - [ ] Конфликт останавливает очередь, сохраняет все worktree/ветки и не теряет metadata.
  > - [ ] Очередь re-anchor'ит вердикт на стек-дерево **после** стек-верификации (как в `finishQueue`); single-item `finish` остаётся строгим и при code drift требует re-review. Тест на оба пути.
  > - [ ] Audit #2 запускается после опустошения очереди и покрывает все merge'и.
  > - [ ] Тесты: зелёный стек, красный стек с бисекцией, конфликт, re-anchor.
  > - [ ] Сценарий «B review → A merge (код) → B finish»: single-item finish не принимает stale молча (требует re-review), очередь re-anchor'ит после стек-верификации. Тест на оба пути обязателен.
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-auto-merge-on-pass.md` — очередь наполняется вердиктами.
  > - `harness-batch-touch-map.md` — какие item'ы вообще стоит ставить рядом.
  > - `docs/backlog/1.27.0/audit-batch-review.md` — семантический слой поверх стек-гейта.
  >
  > Source: docs/backlog/working/1.26.5/harness-merge-queue-default.md
- ⬜ Harness multi runner
  > > Релиз v1.26.5 (P2). Многопроцессный режим — только как раннеры одной очереди с единственным писателем trunk, а не как N независимых кондукторов.
  >
  > ## Контекст
  >
  > Пять независимых инстансов по 4 item'а — это пять писателей в одну машину состояний: дубликат claim, потерянные обновления `roadmap.json`, откат чужого metadata-коммита, гонки merge-queue, общий кэш/БД, rate limit провайдера. Это уже разобрано и не повторяется здесь как «решение».
  >
  > Масштабирование по умолчанию — один координатор с W слотами (`harness-slot-pool.md`). Многопроцессность нужна только если W в одном процессе упирается в потолок; тогда процессы должны быть **взаимозаменяемыми раннерами**, а не хозяевами плана.
  >
  > ## Что делает
  >
  > 1. **Общая durable-очередь.** Item claim с lease/TTL и heartbeat; атомарный захват (можно переиспользовать паттерн `agent-teams/task-list.ts` или SQLite `UPDATE ... WHERE`).
  > 2. **Единственный писатель trunk.** Короткий мьютекс/lease только вокруг `finish`, `roadmap_audit`, metadata-записи; раннеры пишут только свои worktree.
  > 3. **Один глобальный merge-queue.** Порядок merge'ей общий; audit #2 покрывает merge'и всех раннеров.
  > 4. **Crash recovery.** Истёкший lease item'а возвращается в очередь; worktree сироты подбирается/абортится по политике.
  > 5. **UI/статус.** Видно, какой раннер какой item держит; попытка второго владельца отклоняется.
  > 6. **Opt-in.** Дефолт остаётся «один координатор»; multi-runner включается флагом.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/session/goal.ts`, `session/autopilot.ts` — состояние прогона/раннера
  > - `packages/opencode/src/nocowboy/roadmap/worker-session.ts` — claim/lease
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — finish/audit под мьютексом
  > - `packages/opencode/src/nocowboy/agent-teams/task-list.ts` — атомарный claim как референс
  >
  > ## AC
  >
  > - [ ] N процессов-раннеров берут разные item'ы; гонка не даёт дубликата claim.
  > - [ ] Только один процесс пишет trunk; `roadmap.json` не теряет обновления.
  > - [ ] Убитый раннер: lease истекает, item возвращается, сиротский worktree обрабатывается.
  > - [ ] Merge-queue глобальная; audit #2 покрывает все merge'и.
  > - [ ] Режим opt-in; дефолт — один координатор; без `harness-workspace-lease` не включается.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-workspace-lease.md` — предусловие.
  > - `harness-slot-pool.md` — очередь слотов.
  > - `harness-merge-queue-default.md` — глобальная очередь merge'ей.
  >
  > Source: docs/backlog/working/1.26.5/harness-multi-runner.md
- ⬜ Harness resource governor
  > > Релиз v1.26.5. Ширина 8–20 не должна превращаться в трэшдинг: общий семафор на тяжёлые команды, token bucket на провайдера, изоляция портов/БД.
  >
  > ## Контекст
  >
  > Поднять ширину легко, но на этой машине уже 76 °C и ~3 ядра средней нагрузки при одном audit-процессе на 186% CPU. Двадцать параллельных `test`/`typecheck`/`audit` на 20 потоках дадут троттлинг и **увеличат** время на item. Плюс:
  > - провайдер моделей имеет общий rate limit на все сессии;
  > - e2e/Playwright используют общие порты и БД — два прогона дают ложные FAIL;
  > - дочерние процессы (серверы, MCP) могут осиротеть.
  >
  > ## Что делает
  >
  > 1. **Глобальный семафор тяжёлых команд.** `test`, `typecheck`, audit, build — не больше K одновременно (по умолчанию 4–6, конфигурируемо). Остальные ждут с записанным временем ожидания.
  > 2. **Общий token bucket провайдера.** Лимит одновременных/почасовых вызовов на все субагенты; 429 → backoff, а не retry storm.
  > 3. **Изоляция окружения.** Каждый item/раннер получает свои порты, temp DB, temp dirs; никаких общих e2e-артефактов.
  > 4. **Очистка.** При cancel/finish убивается дерево дочерних процессов; worktree удаляется; сироты не копятся.
  > 5. **Наблюдаемость.** В статусе прогона видны: занятые слоты, очередь тяжёлых команд, ожидание провайдера, load average.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/worktree-runner.ts` — запуск команд
  > - `packages/opencode/src/nocowboy/roadmap/worker-session.ts` / `tool/task.ts` — субагенты и провайдер
  > - `packages/opencode/src/nocowboy/audit/*` — audit-процессы
  > - конфиг `nocowboy.json` — лимиты
  >
  > ## AC
  >
  > - [ ] При W=8 одновременно идёт не больше K тяжёлых команд; остальные ждут, ожидание записано.
  > - [ ] E2E получает изолированные порты/БД; кросс-прогонных коллизий нет.
  > - [ ] 429 вызывает backoff; retry storm невозможен; прогон фиксирует инцидент.
  > - [ ] Cancel/finish не оставляет сиротских процессов и worktree.
  > - [ ] Статус показывает слоты, очередь команд, провайдерское ожидание, load.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-slot-pool.md` — ширина пула.
  > - `harness-width-8-benchmark.md` — замер под губернатором.
  > - `harness-item-metrics.md` — ожидание как отдельная фаза.
  >
  > Source: docs/backlog/working/1.26.5/harness-resource-governor.md
- ⬜ Harness review quality guard
  > > Релиз v1.26.5. Скорость не должна покупаться штампованным PASS: измеримая точность ревьюера и выборочная adversarial re-review.
  >
  > ## Контекст
  >
  > При 20 item'ах за 2–4 часа человек физически не просматривает каждый дифф. До появления LLM `batch-review` (1.27.0) единственный per-item гейт — reviewer. Если ревьюер начнёт штамповать APPROVED, скорость станет фиктивной, а audit #2 и batch-review будут ловить дефекты поздно.
  >
  > Уже есть `review_verdict` с обязательными AC/domain evidence; это надо не ослабить, а измерить.
  >
  > ## Что делает
  >
  > 1. Выборка APPROVED item'ов на прогон (каждый N-й и **все** high-risk домены: security/data/api/infra/deps) уходит на adversarial re-review другой моделью.
  > 2. Учёт escaped defects: что audit #2 / 1.27.0 batch-review / последующий прогон нашли в уже принятом item'е.
  > 3. Метрика точности ревьюера (precision по подтверждённым находкам, доля escaped) в отчёте прогона.
  > 4. Падение ниже порога открывает backlog-тикет и **не** молчит.
  > 5. APPROVED без полного evidence-цепочки (AC, domain checks, текущий tree) невозможен — это уже enforced, тест обязателен.
  > 6. Auto-merge (см. `harness-auto-merge-on-pass.md`) не срабатывает при неполной evidence-цепочке.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/tool/review_verdict.ts` — evidence
  > - `packages/opencode/src/nocowboy/roadmap/evidence-report.ts` — отчёт
  > - `packages/opencode/src/nocowboy/audit/*` — escaped defects, batch-review
  > - `packages/opencode/src/nocowboy/roadmap/metrics.ts` — precision/escaped
  >
  > ## AC
  >
  > - [ ] APPROVED без полного AC/domain evidence невозможен; тест.
  > - [ ] Прогон фиксирует вердикты, выборочные re-review и escaped defects.
  > - [ ] Precision-метрика печатается; падение ниже порога открывает тикет.
  > - [ ] High-risk домены всегда попадают в выборку или во вторую модель.
  > - [ ] Auto-merge не срабатывает при неполной evidence-цепочке.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-auto-merge-on-pass.md` — гейт на автоматический merge.
  > - `docs/backlog/1.27.0/audit-batch-review.md` — межтикетный слой.
  > - `harness-item-metrics.md` — precision и escaped в сводке.
  >
  > Source: docs/backlog/working/1.26.5/harness-review-quality-guard.md
- ⬜ Harness slot pool
  > > Релиз v1.26.5. Не волны «батч → merge всех → audit → следующий батч», а пул из W слотов: освободился слот — сразу берём следующий готовый item.
  >
  > ## Контекст
  >
  > Сейчас протокол волновой (`autopilot.txt`, «One batch per turn»):
  > 1. батч из W item'ов;
  > 2. ждём все merge'и;
  > 3. audit #2;
  > 4. только потом следующий батч.
  >
  > Даже при ширине 4 быстрый item простаивает, пока медленный сосед не закончит; после merge'ей работа останавливается на audit; следующий батч начинается новым ходом кондуктора. Именно это даёт «утром поставил — весь день ждёшь». При 20 item'ах волны по 4 — это пять последовательных циклов.
  >
  > ## Что делает
  >
  > 1. **Пул слотов в durable-состоянии прогона:** W item'ов в полёте.
  > 2. Как только item дошёл до `merged`, слот освобождается и харнесс атомарно клеймит следующий `planned`, чьи `depends_on` уже `done`, в порядке roadmap.
  > 3. Merge'ы по-прежнему сериализованы очередью; пока `ready > 0`, audit #2 не мешает старту новых item'ов, полный аудит идёт в конце (см. `harness-audit-scope.md`).
  > 4. Рестарт процесса восстанавливает пул из состояния; повторный claim невозможен.
  > 5. Заблокированный item освобождает слот с точной причиной, а не держит весь прогон.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/session/autopilot.ts` — `batch()`, `resumeHandoff`, состояние прогона
  > - `packages/opencode/src/nocowboy/session/goal.ts` — durable goal state
  > - `packages/opencode/src/nocowboy/roadmap/worker-session.ts` — claim/resume
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — merged → освобождение слота
  >
  > ## AC
  >
  > - [ ] При 20 готовых item'ах и W=8 item 9 стартует до того, как все 1–8 смержены (как только освободился слот).
  > - [ ] `depends_on` никогда не нарушается; заблокированный item освобождает слот с причиной.
  > - [ ] Порядок claim детерминирован (roadmap order); дубликат claim невозможен после рестарта.
  > - [ ] Рестарт продолжает пул из durable-состояния.
  > - [ ] Audit #2 покрывает каждый merge до `done`; item не становится `done` раньше аудита.
  > - [ ] Тесты: синтетические 20 item'ов с fake clock; освобождение слота; рестарт.
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-workspace-lease.md` — пул работает под lease.
  > - `harness-audit-scope.md` — полный аудит только в конце, scope на границах.
  > - `harness-item-metrics.md` — доказательство ускорения.
  >
  > Source: docs/backlog/working/1.26.5/harness-slot-pool.md
- ⬜ Harness width 8 benchmark
  > > Релиз v1.26.5. Прежде чем менять дефолт ширины, замерить 4 / 6 / 8 на одном и том же наборе item'ов и доказать выигрыш.
  >
  > ## Контекст
  >
  > `DEFAULT_ROADMAP_PARALLEL = 4`, `ROADMAP_PARALLEL_MAX = 8` (`session/goal.ts`). Поднять до 8 — конфиг, но без метрик и губернатора это лотерея: провайдер может упереться в лимит, локальные тесты — в троттлинг. Цель x5 требует ширины; решение о дефолте должно быть основано на данных.
  >
  > ## Что делает
  >
  > 1. Стабильный набор из 20 готовых item'ов (реальные audit-тикеты или синтетические с фиксированным объёмом).
  > 2. Прогон на ширинах 4, 6, 8: одна машина, один профиль моделей, один HEAD.
  > 3. Замер: wall time, throughput, p50/p90 фаз, токены, 429, load average, audit pass rate, число ретраев.
  > 4. Отчёт в `docs/analysis/` (или `docs/audit/`), с выводом и рекомендацией дефолта.
  > 5. Если 8 не даёт целевого x5, замерить 10–12 и решить, поднимать ли `ROADMAP_PARALLEL_MAX` (сейчас жёсткий cap 8).
  > 6. Дефолт меняется только при подтверждённом выигрыше без роста false-PASS/escaped defects; иначе остаётся 4 и фиксируется причина.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/session/goal.ts` — константы и clamp
  > - `packages/opencode/src/nocowboy/session/autopilot.ts` — batchWidth
  > - `packages/opencode/src/nocowboy/roadmap/metrics.ts` (из `harness-item-metrics.md`)
  >
  > ## AC
  >
  > - [ ] Есть отчёт по 4 / 6 / 8 на одном наборе; условия воспроизводимы.
  > - [ ] Ширина 8 показывает измеренный выигрыш — или отчёт объясняет, почему нет.
  > - [ ] Нет роста false-PASS / escaped defects; провалы маршрутизируются.
  > - [ ] Дефолт изменён только по данным; `ROADMAP_PARALLEL_MAX` и обоснование задокументированы.
  > - [ ] Если 8 насыщается, есть замер 10–12 и решение по cap, а не молчаливое «8 хватит».
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - Не путать с 1.27.0 `docs-harness-benchmark.md` — там сравнение харнессов; здесь внутренний замер ширины.
  >
  > - `harness-item-metrics.md` — источник цифр.
  > - `harness-resource-governor.md` — защита от трэшдинга.
  > - `harness-slot-pool.md` — пул, на котором меряется ширина.
  >
  > Source: docs/backlog/working/1.26.5/harness-width-8-benchmark.md
- ⬜ Harness workspace lease
  > > Релиз v1.26.5. Пока идёт roadmap-прогон, trunk принадлежит ему: второй инстанс и его субагенты не могут писать в основную рабочую копию.
  >
  > ## Контекст
  >
  > Сегодня запрет «не меняй, пока идёт прогон» живёт только в тексте промпта. Это не защита:
  >
  > - цели хранятся по сессии (`goalFile(sessionID)` в `session/goal.ts`), поэтому новый инстанс может взвести свою roadmap-цель;
  > - `worktree start` идемпотентен: при существующем worktree он просто переподключается (`task-worktree.ts`) — проверки владельца нет;
  > - `finish` пишет `docs/roadmap.json` через read-modify-write, а при откате делает `git reset --mixed <preDocsHead>`; при чужом коммите между этими точками можно снести чужую запись;
  > - 2026-11-07: незакоммиченный перенос доков в trunk заблокировал три finish подряд на ~9 часов (лог `2026-11-07T101048.log`, 21:19 / 22:55 / 02:56).
  >
  > Промпт не может быть единственным гейтом: нужен машинный lease на уровне выполнения инструментов.
  >
  > ## Что делает
  >
  > 1. **Trunk lease.** Активный roadmap-прогон берёт эксклюзивный `Flock` (`packages/core/src/util/flock.ts`, уже кросс-процессный) на время прогона. Ключ лока — путь общего git-dir (`git rev-parse --git-common-dir`), сам lock-файл `Flock` держит в своём state-каталоге; `staleMs` и интервал heartbeat конфигурируемы для длинного прогона. `Flock` держится на heartbeat: держатель обязан запускать `startHeartbeat`; после падения лок переиспользуется по `staleMs` (60 с по умолчанию), а `pid`/`bootId` в метаданных позволяют отличить мёртвого владельца от живого.
  > 2. **Метаданные рядом с локом.** `ownerSession`, `pid`, `bootId`, `runId`, `worktree`, `since`, `heartbeatAt`. Метаданные — для UI и сообщения об ошибке; авторитет — lock-dir + token + heartbeat, метаданные только информативны.
  > 3. **Permission gate.** Мутирующие инструменты (`edit`, `write`, `patch`, `apply_patch`, bash, классифицированный как пишущий, `worktree start|finish|abort|queue`, агентский `roadmap import`, `roadmap_audit`) проверяют: держит ли этот процесс trunk lease, либо работает ли сессия в своём арендованном item-worktree. Read-only (`read`, `grep`, `glob`, `git status/log/diff`, тесты) проходят всегда. Для bash у не-владельца — консервативный allowlist; неизвестная команда считается пишущей и отклоняется.
  > 4. **Субагенты.** Наследуют lease родителя, но ограничены своим `directory`; worker без `directory` получает отказ, а не молча пишет в trunk.
  > 5. **Второй инстанс.** Получает типизированную ошибку `WorkspaceLocked { owner, since, runId, worktree }` и read-only режим. TUI показывает бейдж и владельца; ввод в мутирующем режиме отклоняется.
  > 6. **Force unlock.** `/unlock --force` сначала останавливает прогон, потом снимает лок. Двух писателей не бывает.
  > 7. **Детектор дрейфа.** Перед каждой стадией/merge — отпечаток trunk: `HEAD` + `git status --porcelain=v2` + tree hash. Изменился вне ожидаемых roadmap-метаданных — прогон останавливается сразу с точным списком путей, а не через восемь часов.
  > 8. **Легальный выход.** Второй инстанс может работать в своём изолированном worktree/ветке; trunk пишет только держатель lease, merge — позже.
  >
  > ## Точки кода
  >
  > - `packages/core/src/util/flock.ts` — кросс-процессный лок
  > - `packages/opencode/src/permission/index.ts`, `permission/evaluate.ts`, `permission/rule.ts` — гейт мутирующих инструментов
  > - `packages/opencode/src/nocowboy/session/goal.ts`, `session/autopilot.ts` — захват/удержание lease прогоном
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — finish/queue под lease, drift fingerprint
  > - `packages/opencode/src/nocowboy/tool/worktree.ts`, `tool/roadmap-audit.ts` — действия под lease
  > - TUI sidebar/session — бейдж владельца и read-only состояние
  >
  > ## AC
  >
  > - [ ] Два процесса: A держит прогон; `edit`/`write`/`patch`/мутирующий bash/`worktree start|finish|abort`/агентский `roadmap import` из B отклоняются типизированной ошибкой; read-only инструменты работают; неизвестная bash-команда у B отклоняется.
  > - [ ] Субагент с `directory` item-worktree пишет там; worker без `directory` отклоняется.
  > - [ ] Падение A освобождает `flock`; устаревший metadata-файл не блокирует новый прогон и не даёт двух владельцев.
  > - [ ] Force unlock сначала отменяет прогон; после этого лок снят; два писателя невозможны.
  > - [ ] Дрейф trunk вне разрешённых roadmap-путей останавливает прогон до merge и перечисляет файлы.
  > - [ ] TUI показывает владельца и read-only; запрет не зависит от того, прочитала ли модель промпт.
  > - [ ] Тесты: кросс-процессный захват, stale metadata, область субагента, drift.
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.26.5
  >
  > ## Связь
  >
  > - `harness-slot-pool.md` — пул слотов работает под тем же lease.
  > - `harness-multi-runner.md` — многопроцессный режим возможен только после этого тикета.
  > - `harness-audit-scope.md` — запись roadmap под общим trunk-мьютексом.
  >
  > Source: docs/backlog/working/1.26.5/harness-workspace-lease.md

---
