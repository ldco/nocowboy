# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.23.0

- 🔵 Детерминированные правила на knowledge-graph: циклы, слои, мёртвый код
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

- 🔵 Self-application: аудит на самом NoCowboy как release-артефакт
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

- 🔵 Audit dead code shrink continuation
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
  `verify:file docs/features/audit-dead-code-shrink-continuation.md`
  `verify:test packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts`
  `verify:cmd bun run audit:budget -- --release-version 1.25.0`
- 🔵 Audit import cycles self-reexport policy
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
  `verify:file docs/features/audit-import-cycles-self-reexport-policy.md`
  `verify:test packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/release-report.test.ts`

---

## v1.26.0

- 🔵 Harness feature evidence report
  > > Релиз v1.26.0. Человеку нужен отчёт по фиче, а не чтение всего diff.
  >
  > ## Контекст
  >
  > `docs/features/<id>.md` сейчас генерируется из `roadmap.json` и содержит описание
  > плюс «File existence: not tracked». Это заглушка. После `harness-merge-proof`
  > появляется машиночитаемый proof; из него нужно сделать человеческий отчёт.
  >
  > ## Что делает
  >
  > - Генерирует `docs/features/<id>.md` из proof-артефакта:
  >   summary, изменённые файлы/diffstat, verify-команды и exit code, таблица AC,
  >   verdict reviewer'а, риски, rollback, явные unchecked-зоны.
  > - Детерминированно: дата из `--date` / commit date; одинаковые входы → одинаковые
  >   байты. JSON-сайдкар рядом.
  > - Переиспользует рендерер `audit/release-report.ts`; второго рендерера нет.
  > - Файл входит в `feature.verify` как `type: file`, поэтому audit #2 падает, если
  >   отчёт отсутствует или пуст.
  > - Без нового UI и без отдельного движка метрик.
  >
  > ## Точки кода
  >
  > - `scripts/generate-feature-docs.ts`, `scripts/generate-docs.ts`
  > - `packages/opencode/src/nocowboy/audit/release-report.ts` — общий renderer
  > - `packages/opencode/src/nocowboy/roadmap/verify.ts` — `type: file`
  > - новый `packages/opencode/src/nocowboy/roadmap/evidence-report.ts`
  > - тесты: `test/nocowboy/feature-evidence-report.test.ts`, `test/nocowboy/docs-gen.test.ts`
  >
  > ## AC
  >
  > - `docs/features/<id>.md` содержит все секции выше; плейсхолдеров нет.
  > - Отчёт строится из proof-артефакта, а не из `notes`.
  > - Одинаковые входы дают байт-идентичный отчёт; JSON-сайдкар создаётся.
  > - `feature.verify` содержит отчёт как `type: file`; audit #2 валит item без него.
  > - Рендерер переиспользован; дублирующего markdown-рендерера нет.
  > - `docs:check`, typecheck и тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-feature-evidence-report.md
  `verify:file docs/features/harness-feature-evidence-report.md`
  `verify:test packages/opencode/test/nocowboy/feature-evidence-report.test.ts`
  `verify:test packages/opencode/test/nocowboy/docs-gen.test.ts`
- 🔵 Harness worker sandbox
  > > Релиз v1.26.0. Worktree изолирует файлы, но не execution. Worker не должен видеть прод.
  >
  > ## Контекст
  >
  > Roadmap-item выполняется в `git worktree`, но процесс наследует окружение хоста:
  > `DATABASE_URL`, `*_PROD_*`, cloud-креды и сеть. Это не sandbox. `/sandbox` есть,
  > но это ручная команда, не режим roadmap-прогона.
  >
  > ## Что делает
  >
  > - Вводит профиль worker'а для roadmap/autopilot:
  >   - env scrub: `*_PROD_*`, `DATABASE_URL`, `*_DATABASE_URL`, `AWS_*`, `GCP_*`,
  >     `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`;
  >   - модельные ключи остаются — без них агент не работает;
  >   - network allowlist: package registry + явно разрешённые хосты, остальное deny;
  >   - optional Docker для item'ов с `risk: high`;
  >   - `/sandbox` становится режимом `worktree start`, а не отдельной командой.
  > - Профиль (`mode`, `network`, `env_scrubbed`) пишется в proof-артефакт.
  > - Если политику нельзя применить — fail closed для `risk: high`, warning для обычных.
  > - `off` — только human waiver с owner/reason/expires; audit #2 флагает waiver.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/permission/*` — env/network policy
  > - `packages/opencode/src/nocowboy/tool/worktree.ts`, `roadmap/task-worktree.ts`
  > - `packages/opencode/src/config/*` — схема `sandbox`
  > - `.nocowboy/command/sandbox.md`
  > - тесты: `test/nocowboy/worker-sandbox.test.ts`, `test/nocowboy/permission/*`
  >
  > ## AC
  >
  > - В окружении worker'а нет перечисленных prod/cloud переменных; тест с фейковым env.
  > - Network deny по умолчанию, allowlist — явный; тест на разрешённый/запрещённый хост.
  > - Docker-режим не даёт доступа к хосту, только worktree mount; ограничение задокументировано.
  > - `risk: high` без sandbox не мержится; профиль записан в proof.
  > - `/sandbox` — режим worktree start, не отдельный ручной путь.
  > - Typecheck/тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-worker-sandbox.md
  `verify:file docs/features/harness-worker-sandbox.md`
  `verify:test packages/opencode/test/nocowboy/worker-sandbox.test.ts`
- 🔵 Prompt eval and token budget
  > > Релиз v1.26.0. Промпты влияют на качество кода и на токены; без eval это мнение, а не инженерия.
  >
  > ## Контекст
  >
  > В репозитории 16 model-specific промптов (`packages/opencode/src/session/prompt/*.txt`, 121 KB суммарно, включая
  > `nocowboy-ru.txt`), плюс правила `.nocowboy/rules/*`, `AGENTS.md`, tool prompts, MCP tool descriptions, skills.
  > Есть бюджеты (`budget.ts`: `max_cost_usd`/`max_tokens`), compaction/pruning, лимиты tool output и учёт токенов
  > (`session/llm.ts`). Но **нет eval-корпуса** (тесты промптов — контрактные/snapshot, не качество) и **нет явного
  > prompt caching** (`cache_control` в коде не найден; работает только автоматический кэш провайдера, если есть).
  >
  > ## Что делает
  >
  > - Инвентаризация промптов и карта композиции: system + rules + AGENTS + tool schemas + MCP descriptions + skills +
  >   memory + retrieved context + conversation + tool outputs. Замер доли каждого в токенах.
  > - Eval-корпус: задачи × модели × метрики (успех/тест, input/output токены, стоимость, wall time, ретраи,
  >   вмешательства человека, качество результата).
  > - Baseline текущих промптов; поиск token sinks; оптимизация: prompt caching (стабильный префикс), дедуп правил,
  >   progressive disclosure (длинные reference — в skills), model-specific варианты, дисциплина вывода,
  >   tool-output budgets, compaction.
  > - Гейт: изменение промпта не ухудшает успех и не увеличивает токены на успешную задачу сверх порога; результаты
  >   сохраняются.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/session/prompt/*.txt`, `session/system.ts`
  > - `.nocowboy/rules/*`, `AGENTS.md`, `packages/opencode/src/tool/*/prompt.ts`
  > - `packages/opencode/src/session/llm.ts`, `compaction.ts`, `packages/opencode/src/nocowboy/budget.ts`
  > - новый `scripts/prompt-eval/*`, corpus/fixtures
  >
  > ## AC
  >
  > - Есть baseline: успех + токены/стоимость на успешную задачу для текущих промптов.
  > - Явный prompt caching реализован/проверен (stable prefix); замер экономии.
  > - Eval запускается одной командой; результаты сохраняются.
  > - Изменение промпта проходит регресс-гейт (успех не хуже, токены не хуже порога).
  > - Есть измеримое улучшение (качество или токены) без деградации второго.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/prompt-eval-and-token-budget.md
  `verify:file docs/features/prompt-eval-and-token-budget.md`
  `verify:test packages/opencode/test/nocowboy/prompt-eval/gate.test.ts`
  `verify:test packages/opencode/test/nocowboy/prompt-eval/inventory.test.ts`

---
