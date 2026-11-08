# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.23.0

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
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-contract-drift
  >     ✅ test packages/opencode/test/nocowboy/audit/languages/matcher.test.ts
  >     ✅ file packages/opencode/src/nocowboy/audit/release-report.ts
  >     ✅ file scripts/audit-release-report.ts
  >     ✅ file docs/releases/1.24.0-audit.md
  >     ✅ file docs/features/audit-self-application-r
  > Audit #2 FAILED — re-opened for a fix: FAIL audit-contract-drift
  >     ✅ file docs/features/harness-review-quality-guard.md
  >   📌 Harness width 8 benchmark [v1.26.5]
  >     ✅ test packages/opencode/test/nocowboy/roadmap/width-benchmark.test.ts
  >     ✅ file packages/opencode/src/nocowboy/roadmap/width-benchmark.ts
  >     ✅ file docs/analysis/harness
  `verify:test packages/opencode/test/nocowboy/audit/contract/contract.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/rules/contract.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/typescript.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/roadmap.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/python.ts`
  `verify:file packages/opencode/src/nocowboy/audit/contract/go.ts`
  `verify:file scripts/contract-audit.ts`
  `verify:file docs/features/audit-contract-drift.md`

---

## v1.26.5

- 🔵 Harness item pipeline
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
  `verify:test packages/opencode/test/nocowboy/item-pipeline.test.ts`
  `verify:test packages/opencode/test/nocowboy/item-pipeline-contract.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/item-pipeline.ts`
  `verify:file docs/features/harness-item-pipeline.md`
- 🔵 Harness multi runner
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
  `verify:test packages/opencode/test/nocowboy/multi-runner.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/runner-queue.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/multi-runner.ts`
  `verify:file docs/features/harness-multi-runner.md`
- 🔵 Harness slot pool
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
  `verify:test packages/opencode/test/nocowboy/slot-pool.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/slot-pool.ts`
  `verify:file docs/features/harness-slot-pool.md`

---
