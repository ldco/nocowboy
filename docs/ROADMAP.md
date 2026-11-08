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
- 🔵 Harness merge queue default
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
  `verify:test packages/opencode/test/nocowboy/roadmap-merge-queue.test.ts`
  `verify:test packages/opencode/test/nocowboy/auto-merge-on-pass.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/merge-queue.ts`
  `verify:file docs/features/harness-merge-queue-default.md`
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
- 🔵 Harness resource governor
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
  `verify:test packages/opencode/test/nocowboy/governor/semaphore.test.ts`
  `verify:test packages/opencode/test/nocowboy/governor/provider.test.ts`
  `verify:test packages/opencode/test/nocowboy/governor/status.test.ts`
  `verify:file packages/opencode/src/nocowboy/governor/heavy.ts`
  `verify:file docs/features/harness-resource-governor.md`
- 🔵 Harness review quality guard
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
  `verify:test packages/opencode/test/nocowboy/roadmap/review-quality.test.ts`
  `verify:test packages/opencode/test/nocowboy/roadmap/review-quality-audit.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/review-quality.ts`
  `verify:file docs/features/harness-review-quality-guard.md`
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
- 🔵 Harness width 8 benchmark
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
  `verify:test packages/opencode/test/nocowboy/roadmap/width-benchmark.test.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/width-benchmark.ts`
  `verify:file docs/analysis/harness-width-8-benchmark.md`
  `verify:file docs/features/harness-width-8-benchmark.md`
- 🔵 Harness workspace lease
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
  `verify:test packages/opencode/test/nocowboy/workspace-lease.test.ts`
  `verify:file packages/opencode/src/nocowboy/workspace/lease.ts`
  `verify:file docs/features/harness-workspace-lease.md`

---
