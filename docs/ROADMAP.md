# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.23.0

- ⬜ Adversarial-верификация находок
  > ## Контекст
  >
  > LLM-аудит без проверки врёт: часть находок — галлюцинации, часть — стиль,
  > часть — неверная интерпретация кода. SENAR Rule 5 требует независимой проверки
  > результата, а не доверия первому ответу. Верификация должна быть узкой:
  > проверить одну находку дешевле, чем заново читать репозиторий.
  >
  > ## Что делает
  >
  > - Каждая semantic-находка проходит независимого верификатора: другая модель,
  >   read-only, с правом запускать repro-команду.
  > - Вердикт `confirmed`/`rejected` с evidence; rejected не попадает в основной
  >   отчёт, а идёт в отдельный раздел с причиной.
  > - Метрика precision = `confirmed / (confirmed + rejected)` по прогону.
  > - Таймаут на repro и запрет на запись в дерево.
  > - Ручной spot-check как attestation, если repro не автоматизируется.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/review/review.ts` — базовая модель ревью.
  > - `packages/opencode/src/nocowboy/review/cascade.ts` — выбор модели.
  > - `packages/opencode/src/nocowboy/agent-manager/` — запуск отдельного агента.
  > - `packages/opencode/src/nocowboy/audit/verify/verifier.ts` — контракт
  >   верификатора.
  > - `packages/opencode/src/nocowboy/audit/verify/repro.ts` — запуск repro.
  > - `packages/opencode/test/nocowboy/audit/verify/` — тесты.
  >
  > ## AC
  >
  > - Верификатор — отдельный агент/модель, read-only, с правом запускать repro;
  >   конфигурация покрыта тестом (critical).
  > - Поддельная находка отклоняется (тест с фикстурой).
  > - Реальная находка подтверждается только с evidence.
  > - Rejected не попадает в основной отчёт и имеет причину.
  > - Precision считается и печатается.
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-adversarial-verifier.md
- ⬜ Проверка валидации на границах доверия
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
- ⬜ Детектор дубликатов по нормализованному AST
  > ## Контекст
  >
  > Текстовый поиск дублей ловит форматирование и не ловит копипасту с
  > переименованными переменными. Дублирование — источник рассинхронизации
  > контрактов и повторных багов; RENAR/SENAR требуют проверять поведение, а не
  > форму. Нужен детерминированный AST-детектор, который переиспользует уже
  > построенный граф и не тратит токены.
  >
  > ## Что делает
  >
  > - Нормализация AST: идентификаторы и литералы → placeholder, структура
  >   сохраняется.
  > - Хэширование скользящего окна токенов, порог настраивается.
  > - Кластеризация совпадений и отчёт парами `file:line` + размер блока.
  > - Исключения по путям (generated, fixtures — по конфигу).
  > - Полный прогон ≤ 60 секунд.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/duplication.ts` — нормализация,
  >   окно, хэш.
  > - `packages/opencode/src/nocowboy/knowledge-graph/ast.ts` — источник AST.
  > - `packages/opencode/src/nocowboy/repomap.ts` — список файлов (или заменить на
  >   `listSourceFiles`).
  > - `packages/opencode/test/nocowboy/audit/duplication/` — фикстуры.
  >
  > ## AC
  >
  > - Копипаста выше порога ловится, переименование идентификаторов не ломает
  >   совпадение (critical).
  > - Литералы нормализуются: два блока с разными константами считаются дубликатом.
  > - Порог по токенам конфигурируем; ниже порога правило не срабатывает.
  > - Отчёт содержит пару `file:line` и размер блока.
  > - Полный прогон ≤ 60s на текущем репозитории (замер в тесте).
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P2
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-duplication.md
- 🔵 Аудит-находка: единая модель и реестр правил
  > ## Контекст
  >
  > Сейчас у проверок нет общего формата результата: `scripts/quality-ratchet.ts`
  > печатает свои счётчики, `ts-check.ts` отдаёт Map диагностик,
  > `packages/opencode/src/nocowboy/roadmap/audit.ts` — verdict, `review/*` —
  > свободный текст. Из-за этого находки нельзя сложить, дедуплицировать между
  > прогонами, приоритизировать и отдать в roadmap.
  >
  > Без единой модели любой новый детектор (граф, контракты, семантика) становится
  > ещё одним несовместимым выводом. Это первый тикет релиза: он задаёт контракт,
  > на который опираются остальные тикеты.
  >
  > Харнесс обслуживает любой язык, поэтому модель находки обязана быть
  > языко-независимой: `language` — часть контракта, а не деталь конкретного
  > детектора.
  >
  > ## Что делает
  >
  > - Тип `AuditFinding`: `id`, `language`, `ruleId`, `ruleVersion`, `severity`,
  >   `confidence` (`confirmed` | `hypothesis`), `detector` (`deterministic` |
  >   `semantic` | `hybrid`), `path`, `line`, `evidence`, `repro`, `message`.
  > - Stable id = хэш `language + ruleId + path + symbol`; переживает перезапуск и
  >   сдвиг строк и не сталкивается между языками.
  > - Версионируемый реестр правил: `(language, id)`, `version` (semver), `scope`,
  >   `detector`, `autofixable`; дубликат `(language, id)` и невалидный semver
  >   отвергаются.
  > - Неизвестный язык не отбрасывает находку: `language: "unknown"` и явная
  >   запись в покрытии.
  > - Дедуп: две находки одного правила на одном символе коллапсируют в одну с
  >   объединённым evidence.
  > - Отчёт: JSON, совместимый с SARIF 2.1.0, и текстовый рендер с severity,
  >   confidence и evidence.
  > - CLI: `nocowboy audit rules` (каталог правил) и `nocowboy audit report --json`.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/finding.ts` — тип, stable id, дедуп.
  > - `packages/opencode/src/nocowboy/audit/registry.ts` — реестр и валидация.
  > - `packages/opencode/src/nocowboy/audit/report.ts` — SARIF и текстовый рендер.
  > - `packages/opencode/src/nocowboy/cli/cmd/audit.ts` — команда.
  > - `packages/opencode/src/nocowboy/commands.ts` — регистрация команды в CLI.
  > - `packages/opencode/test/nocowboy/audit/` — тесты модели и отчёта.
  >
  > ## AC
  >
  > - JSON-схема `AuditFinding` валидирует образец; `report --json` проходит
  >   SARIF 2.1.0-валидатор в тесте (critical).
  > - `language` присутствует в каждой находке; реестр ключуется
  >   `(language, ruleId)`; неизвестный язык сохраняется как `unknown`, а не теряется
  >   (тест).
  > - Stable id воспроизводим: одинаковые `language+ruleId+path+symbol` на разных
  >   прогонах дают один id, разные символы — разные (тест).
  > - Реестр отвергает дубликат `(language, id)` и невалидный semver (тест).
  > - Дедуп одного правила на одном символе даёт одну находку с объединённым
  >   evidence (тест).
  > - `nocowboy audit rules` печатает каталог, `nocowboy audit report --json` —
  >   валидный JSON (CLI-тест).
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-finding-model.md
  `verify:test packages/opencode/test/nocowboy/audit/finding.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/registry.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/report.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/cli.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/finding.ts`
  `verify:file packages/opencode/src/nocowboy/audit/registry.ts`
  `verify:file packages/opencode/src/nocowboy/audit/report.ts`
  `verify:file docs/features/audit-finding-model.md`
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
- ⬜ Инкрементальность, кэш и бюджет токенов
  > ## Контекст
  >
  > Главная причина, почему Traycer «ест много токенов»: каждый прогон заново
  > читает репозиторий. Встроенный аудит не должен повторять эту ошибку. Граф и
  > хэши файлов уже есть, значит повторный прогон без изменений может стоить ноль
  > LLM-вызовов, а обычная проверка — ограничиваться diff-зоной.
  >
  > ## Что делает
  >
  > - Кэш по ключу `(file hash, rule version, graph hash)`.
  > - Diff-mode: изменённые файлы плюс callers/callees из графа.
  > - Жёсткий бюджет на токены и время; при исчерпании отчёт содержит покрытие и
  >   список непроверенного, а не молчит.
  > - Явный exit-код для «бюджет исчерпан, проверено частично».
  > - Инвалидация только затронутой зоны при изменении одного файла.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/cache.ts` — кэш и ключи.
  > - `packages/opencode/src/nocowboy/audit/incremental.ts` — diff-mode и граф-соседи.
  > - `packages/opencode/src/nocowboy/indexing.ts` — хэши и индекс.
  > - `packages/opencode/src/nocowboy/budget.ts`, `phase-cost.ts` — бюджетная модель.
  > - `packages/opencode/src/nocowboy/knowledge-graph/provider.ts` — callers/callees.
  > - `packages/opencode/test/nocowboy/audit/incremental/` — тесты.
  >
  > ## AC
  >
  > - Повторный прогон без изменений делает 0 LLM-вызовов (счётчик в тесте)
  >   (critical).
  > - Изменение одного файла инвалидирует только его зону плюс callers/callees
  >   (тест).
  > - Diff-mode включает граф-соседей, а не только изменённые файлы.
  > - При исчерпании бюджета отчёт содержит покрытие и список непроверенного,
  >   exit-код определён.
  > - Кэш-ключ включает rule version и graph hash (тест инвалидации).
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-incremental-budget.md
- ⬜ Language packs — правила аудита по языкам
  > ## Контекст
  >
  > NoCowboy — харнесс: его собственный код на TypeScript, но код пользователей
  > может быть на любом языке. Значит аудит обязан быть языко-независимым по
  > контракту, а не по текущему стеку.
  >
  > Сейчас tree-sitter в `@nocowboy/indexing` поддерживает ~40 расширений
  > (`packages/nocowboy-indexing/src/tree-sitter/index.ts`), но структурированные
  > definitions/call edges (`tree-sitter/ast.ts`) — только TS/JS/TSX. Без языковых
  > пакетов аудит любого другого языка деградирует либо в текстовый поиск, либо в
  > LLM-перечитывание репозитория — то есть в Traycer с его ценой и
  > нестабильностью.
  >
  > Конспекты в соседнем каталоге `books/` (K&R C, CSS, JS, Svelte, Flutter, C
  > advanced, Rust, OWASP) — таксономия идиом, а не набор правил. Пакет берёт из
  > них направление, но каждое правило обязано быть конкретным детектором.
  >
  > ## Что делает
  >
  > - Схема пакета: `language`, detection (расширения + манифесты), parser
  >   capabilities (`parse | definitions | calls | confidence`), список правил,
  >   идиомы и типовые дефекты, security-правила, test conventions, bad/good
  >   примеры.
  > - Приоритетные пакеты: TS/JS, Python, Go, Rust, C/C++, Java/Kotlin, C#, PHP,
  >   Ruby, Swift.
  > - Конкретные детекторы, а не проза. Примеры: Python — mutable default args,
  >   bare `except`, `eval`, `pickle`, `subprocess(shell=True)`; Go —
  >   проигнорированные ошибки, goroutine leaks, отмена контекста; Rust — `unwrap`
  >   в библиотеке, `unsafe` без обоснования; C — UB, размеры буферов; Java —
  >   `equals/hashCode`, утечки ресурсов; PHP — type juggling, SQLi; Ruby — mass
  >   assignment.
  > - Detection: расширения + манифесты (`package.json`, `pyproject.toml`,
  >   `go.mod`, `Cargo.toml`, `pom.xml`/`build.gradle`, `composer.json`, `Gemfile`,
  >   `*.csproj`). Мультиязычный репозиторий выбирает все релевантные пакеты.
  > - Загрузка по требованию: 2–4k токенов на пакет, только для обнаруженных
  >   языков; отсутствующий язык не грузится.
  > - Неизвестный язык — явная запись в покрытии (`unsupported-language`), а не
  >   «чисто».
  > - Пакет ссылается на источник (`books/...`, спецификация, линтер), но не
  >   копирует прозу книг.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/languages/registry.ts` — реестр пакетов.
  > - `packages/opencode/src/nocowboy/audit/languages/detect.ts` — язык по
  >   расширениям и манифестам.
  > - `packages/opencode/src/nocowboy/audit/languages/<lang>/pack.ts` — правила и
  >   идиомы.
  > - `packages/opencode/src/nocowboy/audit/languages/<lang>/rules.ts` — детекторы.
  > - `packages/nocowboy-indexing/src/tree-sitter/index.ts` — поддерживаемые
  >   расширения.
  > - `packages/nocowboy-indexing/src/tree-sitter/languageParser.ts` — карта
  >   языков/парсеров.
  > - `packages/nocowboy-indexing/src/tree-sitter/ast.ts` — definitions/calls.
  > - `packages/opencode/test/nocowboy/audit/languages/` — фикстуры.
  >
  > ## AC
  >
  > - Минимум три пакета — TS, Python, Go — с detection и ≥5 конкретными
  >   правилами; у каждого правила есть bad/good фикстура (critical).
  > - Detection работает по манифесту и расширению; мультиязычный репозиторий
  >   выбирает все релевантные пакеты (тест).
  > - Неизвестный язык даёт явную запись `unsupported-language` в покрытии, а не
  >   «чисто» (критично).
  > - Пакет не грузится, если языка нет в проекте; бюджет 2–4k токенов на пакет
  >   (тест со счётчиком загрузок).
  > - Каждое правило — runnable matcher, а не текст; тест проверяет срабатывание
  >   на фикстуре.
  > - Проза книг не копируется: пакет ссылается на источник и содержит только
  >   правила/примеры.
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-language-packs.md
- ⬜ RENAR/SENAR-инварианты и метрики качества аудита
  > ## Контекст
  >
  > `docs/archive/competitive-renar-senar.md` разбирает RENAR/SENAR: это
  > методологии без тулинга. Их измеримые инварианты закрывают дыры нашего аудита:
  > позитивные тесты без негативных, фейковые passing-тесты, scope creep и
  > отсутствие метрик самого аудита. NUTAUSIK уже реализует QG-0/QG-2 и
  > attestation; здесь эти идеи переносятся в аудит кода.
  >
  > ## Что делает
  >
  > - RENAR Rule 4: verify/спека без негативного кейса — находка `pos/neg`.
  > - RENAR Rule 5: mutation spot-check на изменённых файлах; выживший мутант =
  >   тест не проверяет поведение. Ручной spot-check как attestation.
  > - Scope creep: файлы в diff вне scope задачи — находка.
  > - Метрики: DER (дефекты, утекшие после PASS), ADR (подтверждённые adversarial),
  >   FPSR; хранение истории и тренд по прогонам.
  > - Отчёт содержит метрики и базу сравнения.
  >
  > ## Точки кода
  >
  > - `scripts/verify-roadmap.ts`, `scripts/lib/roadmap-types.ts` — verify-директивы.
  > - `packages/opencode/src/nocowboy/roadmap/verify.ts` — проверка AC.
  > - `packages/opencode/script/test-runner.ts` — запуск тестов для мутаций.
  > - `packages/opencode/src/nocowboy/audit/metrics/` — DER/ADR/FPSR.
  > - `packages/opencode/src/nocowboy/audit/rules/renar.ts` — pos/neg и scope creep.
  > - `packages/opencode/test/nocowboy/audit/metrics/` — фикстуры.
  >
  > ## AC
  >
  > - Verify/спека без негативного кейса даёт находку; пара pos+neg — чисто
  >   (Rule 4) (critical).
  > - Mutation spot-check: выживший мутант на изменённом файле даёт находку,
  >   убитый — нет (фикстура).
  > - Scope creep: файл в diff вне scope задачи даёт находку.
  > - DER, ADR, FPSR считаются из прогонов и сохраняются с трендом.
  > - Отчёт содержит метрики и базу сравнения.
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P2
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-renar-metrics.md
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
- ⬜ Правила unsafe-паттернов и утечек ресурсов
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
