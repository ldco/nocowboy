# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.28.0

- ⬜ Harness audit cascade
  > > Релиз v1.27.0 (P1). Аудит, демоутируя пункт, не оставляет план нелегальным: зависимые уходят вниз вместе с ним, а нелегальный план не получает PASS.
  >
  > ## Контекст
  >
  > Коммит `d5eac81025` («audit failed — return 0 to in_progress, re-open 5 done
  > feature(s)») вернул в `in_progress` пять фич, но зависимые от них остались
  > `done`. Замер по текущему плану:
  >
  > ```
  > audit-incremental-budget        done  <- audit-graph-core-rules (in_progress)
  > audit-language-packs            done  <- audit-graph-core-rules (in_progress)
  > audit-boundary-validation       done  <- audit-graph-core-rules (in_progress)
  > audit-semantic-subsystems       done  <- audit-graph-core-rules (in_progress)
  > audit-workflow                  done  <- audit-graph-core-rules (in_progress)
  > audit-contract-drift            done  <- audit-graph-core-rules (in_progress)
  > ```
  >
  > Шесть нарушений последовательности. В соседнем проекте — десять, и там их ловит
  > свой `tests/architecture/roadmap-sequencing.test.ts`; в харнессе такой проверки
  > **нет вообще**, поэтому `verify --all` прошёл `322/322` по нелегальному плану.
  >
  > Второй дефект рядом: причина провала пишется в `notes` сырым хвостом вывода
  > верификатора (`FAIL <ids>` + `tail(stdout, 20)`, `audit.ts`), а `notes` получает
  > первые 300 символов. В хвосте — `📌 <фича>` и `✅ …` строки **других** фич.
  > Замер: 10 фич с таким мусором, у одной 4.4 КБ; каждый ночной прогон добавляет
  > ещё кусок, полезная причина тонет.
  >
  > ## Что делает
  >
  > 1. **Каскад демоушена.** `reopenFeaturesUnlocked`: после явного списка —
  >    транзитивно перевести зависимых в `done/merged/in_review` в `in_progress`,
  >    заметка `AUDIT CASCADE: dependency <id> re-opened`; вернуть `cascaded: string[]`.
  >    Именно `in_progress`, а не `blocked`: доказательство зависимого обесценено,
  >    ему нужен повторный прогон, а не ожидание.
  > 2. **Sequencing-гейт в харнессе.** `findSequencingViolations(features)` —
  >    пара `(dependent, dependency)`, где dependent в `in_review/merged/done`, а
  >    dependency не `done`. Аудит после settle: нарушения ≠ [] → FAIL с причиной и
  >    именами пар. Нелегальный план больше не может получить PASS.
  > 3. **Notes не копятся.** Причина провала уходит в `review.audit.error`; в `notes`
  >    — одна строка `Audit #2 FAILED — <ids>`, которая **перезаписывает**
  >    предыдущую audit-строку, а не добавляется к ней.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/archive.ts` — `reopenFeaturesUnlocked`, `settleReviews`
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — построение `reason`, инвариант промоушена, вызов гейта
  > - `packages/opencode/src/nocowboy/roadmap/sequencing.ts` — новый модуль с `findSequencingViolations`
  > - `packages/opencode/test/nocowboy/archive.test.ts`, новый `roadmap-sequencing.test.ts`
  >
  > ## AC
  >
  > - [ ] После аудита с демоушеном `findSequencingViolations(merged.features)` возвращает `[]`.
  > - [ ] Негативная фикстура: нелегальный план (dependent done, dependency in_progress) → аудит FAIL, в причине пара `dependent <- dependency`.
  > - [ ] Фича с пустым `verify[]` не промоутится и видна в `skipped` (не регрессировать `703b6186`).
  > - [ ] Повторный FAIL не увеличивает `notes`: audit-строка заменяется, полный вывод остаётся в `review.audit.error`.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > ## Связь
  >
  > `harness-stale-lock-recovery` (аудит больше не висит), ADR `docs/adr/2026-11-09-audit-demotion-cascade.md`.
  >
  > Source: docs/backlog/working/1.27.0/harness-audit-cascade.md
  `verify:file packages/opencode/src/nocowboy/roadmap/sequencing.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/roadmap/roadmap-sequencing.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/archive.test.ts`
  `verify:typecheck`
- ⬜ Harness boot latency
  > > Релиз v1.27.0 (P1). Старт TUI/сервера вырос примерно вдвое; фазы измерены, виновный шаг не атрибутирован — чинить после замера, а не догадкой.
  >
  > ## Контекст
  >
  > Замер 2026-11-09, бинарь 1.26.6 (`~/.nocowboy/bin/nocowboy`), 3 холодных прогона, кумулятивные `+Nms` из лога:
  >
  > | прогон | file init | provider state | MCP client ready | всего |
  > |--------|-----------|----------------|------------------|-------|
  > | 1 | 311 ms | 493 ms | 3023 ms | ~3.5 s |
  > | 2 | 302 ms | 453 ms | 3154 ms | ~3.7 s |
  > | 3 | 294 ms | 668 ms | 2971 ms | ~3.5 s |
  >
  > Старые логи того же проекта (07–09.11): provider 196–416 ms, MCP ready 1219–3136 ms.
  >
  > Инструментированный `bootstrap.init` (dev): `sessions.init` 11 ms, `webpush` +1 ms, `nutausik` +13 ms (cum 25 ms), `session-export` +4 ms (cum 29 ms). То есть `ensureNutausikRunning` и `Sessions.init` **не** причина, пока MCP-прокси жив.
  >
  > Неатрибутированный разрыв ~1.0–1.25 с лежит между `provider status=completed` и `mcp key=nutausik ... found` (Instance build / tool registry / watcher — ни одна из этих фаз не пишет лог). Подтверждённые остальные шаги: `file init` 294–311 ms, provider init 453–668 ms.
  >
  > Фон, подтверждённый тем же замером (не старт, но постоянный шум): `docs/roadmap.json` читается дважды каждые 2 с (134 чтения за 3 мин реальной сессии, 60–120 мс каждое), `indexing.status` публикуется примерно каждые 250 мс.
  >
  > ## Что делает
  >
  > 1. Инструментировать серверный путь между provider init и MCP-клиентом, назвать фазы ≥200 мс в логе.
  > 2. Убрать двойное чтение `docs/roadmap.json`: один общий кэш на ревизию для всех поверхностей (одно чтение на тик).
  > 3. Бюджет старта как гейт: `script/boot-bench.ts` печатает фазы и падает при регрессии шага.
  >
  > ## AC
  >
  > - [ ] В логе нет молчаливых пауз >200 мс на старте: каждая фаза названа.
  > - [ ] MCP client ready ≤2 с в трёх холодных прогонах.
  > - [ ] `docs/roadmap.json` читается не чаще одного раза на тик ревизии.
  > - [ ] `script/boot-bench.ts` фиксирует фазы и сравнивает с порогами.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > ## Связь
  >
  > `harness-timerfd-leak` (TUI fd), `harness-lock-reaper` (ожидания), `harness-verify-runner-generic` (долгие verify-секции).
  >
  > ## Результат (2026-11-09)
  >
  > Замеры холодного старта TUI, `NOCOWBOY_LOG_LEVEL=DEBUG`, три прогона на каждой сборке:
  >
  > | сборка | instance boot | provider state | MCP client ready | `/provider` RPC |
  > |--------|---------------|----------------|------------------|-----------------|
  > | 15:08 (до refresh + фиксов) | — | 453–668 ms | 2971–3154 ms | не измерялся |
  > | `4311336702` (фиксы + инструментация) | 104 ms | 172–207 ms | 1589–1674 ms | 550 ms |
  > | `fd4139991d` (оптимизация каталога) | 105–262 ms | 126–164 ms | 1108–1219 ms | 208–318 ms |
  >
  > Что найдено и устранено:
  > - **Главная причина «старт стал дольше» — устаревший установленный бинарь.** Бинарь 15:08 был собран до коммита refresh 15:10; пересборка из HEAD срезала MCP-ready с ~3.0 с до ~1.6 с без единой правки кода старта.
  > - **`/provider` RPC 550 мс** — обработчик заново строил каталог models.dev, который инстанс уже построил (235 провайдеров), а TUI запрашивал полные модели на старте (~9k записей через worker RPC). Фикс `fd4139991d`: `provider.catalog()`, identity-only список на старте (`models: "none"`), детали — из `/config/providers`. 550 → 208–318 мс.
  > - Bootstrap-фазы названы в логе (`service=bootstrap phase`, `rpc.slow`, `create phases`); самая большая — config 36 мс.
  > - MCP create — 15–25 мс (не был узким местом).
  >
  > Осталось (не входило в этот замер): двукратное чтение `docs/roadmap.json` каждые 2 с двумя поверхностями и `script/boot-bench.ts` как гейт старта.
  >
  > Source: docs/backlog/working/1.27.0/harness-boot-latency.md
  `verify:file packages/opencode/script/boot-bench.ts`
  `verify:typecheck`
- ⬜ Harness lock reaper
  > > Релиз v1.27.0 (P0). Лок и его брейкер, пережившие процесс или падение машины, снимаются до первого ожидания; всё, что процесс держит, освобождается на выходе.
  >
  > ## Контекст
  >
  > Ночью машина упала во время двух параллельных finish-прогонов. После ребута в
  > `~/.local/state/nocowboy/locks` остались 11 `.lock` + 2 `.breaker`, у всех
  > владельцев PID мёртв: `5c4f62ff…` pid 1418601 (bootId прошлой загрузки),
  > `6fcb6be8…` pid 50961, `63a7acc4…` pid 90945, `14341c9e…` pid 129914 и ещё
  > несколько от 14 июля, 24 сентября, 21 октября, 2 и 6 ноября. Один мёртвый PID
  > (3390287) держал два лока. Локи переживают процесс месяцами.
  >
  > В проекте то же самое в миниатюре: `<git-common-dir>/nocowboy-state/locks/trunk.lock`
  > с мёртвым владельцем. Смертельный дефект (`reclaim()` выбрасывал токен) уже
  > исправлен в `925e2126`, но остались два пробела:
  >
  > 1. **Никто не чистит каталог состояния при старте.** Лок снимается только когда
  >    кто-то пытается его взять и только по правилам stale — до этого он висит.
  > 2. **Release живёт только в `finally`.** Сигнал, `process.exit` и жёсткий обрыв
  >    `finally` не выполняют; лок остаётся, и следующий acquirer ждёт pid-детекцию
  >    или окно stale.
  >
  > Legacy-формат (`meta.json` + `heartbeat`, пишет `Flock` в
  > `~/.local/state/nocowboy/locks`) при этом читается file-lock как «held без
  > владельца»: `owner.json` нет, возраст считается только по каталогу, а heartbeat
  > обновляется отдельным файлом.
  >
  > ## Что делает
  >
  > 1. **Legacy-владелец читается.** `readOwner` — `owner.json`, иначе `meta.json`
  >    (`token/pid/hostname→host/bootId/createdAt→at`). Возраст лока =
  >    `now − max(mtime каталога, mtime heartbeat)`.
  > 2. **Reaper при старте секции.** `reapStaleLocks(stateDir)` — один раз на процесс
  >    на каталог, перед первым acquire: снимает `*.reclaim`/`*.breaker` с мёртвым
  >    владельцем или возрастом > `staleMs`, снимает каталоги с
  >    `inspectDirLock(...).stale`. Живой лок и живой брейкер не трогает.
  > 3. **Release на выходе.** `releaseAllHeldSync()` снимает каталог только если
  >    `readOwner(dir)?.token` совпадает с токеном из `held`. Хук один раз:
  >    `process.once("exit")` + SIGINT/SIGTERM/SIGHUP; сигнал re-raise только если
  >    хук был единственным слушателем (`listenerCount === 1`), чтобы не забрать
  >    управление у других обработчиков.
  > 4. Reaper подключён в `withTrunkLock`, `withTrunkLockSync` и в очередь раннеров.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/workspace/file-lock.ts` — `readOwner`, `lockAgeMs`, `inspectDirLock`, `reapStaleLocks`, `releaseAllHeldSync`, `installExitHook`
  > - `packages/opencode/src/nocowboy/roadmap/trunk-lock.ts` — reaper перед acquire в обоих входах
  > - `packages/opencode/src/nocowboy/roadmap/runner-queue.ts` — reaper перед локом очереди
  > - `packages/opencode/test/nocowboy/file-lock.test.ts` — тесты
  >
  > Часть реализации уже лежит в ветке `wip/harness-lock-reaper` (коммит `3fd84f4d34`,
  > база `703b61864f`; typecheck был зелёный, тестов нет) — брать её как старт, не
  > переписывать. Ветка отстаёт от `master`, а `trunk-lock.ts` и `file-lock.ts`
  > менялись после её базы: при взятии в работу сначала rebase и разбор конфликтов.
  > Относительно списка ниже не реализованы reaper в `runner-queue.ts` и все тесты.
  >
  > ## AC
  >
  > - [ ] Убитый SIGKILL держатель: второй процесс получает лок не позже `staleMs`, без `LockTimeout`.
  > - [ ] Лок с чужим `bootId` переизбирается немедленно.
  > - [ ] Legacy-лок (`meta.json` + `heartbeat`, мёртвый PID) переизбирается; legacy-лок с живым PID и свежим heartbeat — `held`, не отбирается.
  > - [ ] Два процесса одновременно переизбирают один лок: ровно один побеждает, никто не поллит собственный свежий лок.
  > - [ ] `releaseAllHeldSync` снимает свой лок и не снимает чужой (сверка токена).
  > - [ ] Хук не забирает управление у другого SIGTERM-слушателя.
  > - [ ] Reaper не удаляет живой лок и живой брейкер (регресс: два реапера не удаляют свежие локи друг друга).
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.27.0
  >
  > ## Связь
  >
  > `harness-stale-lock-recovery` (1.26.6), ADR `docs/adr/2026-11-09-lock-format-single-source.md`.
  >
  > Source: docs/backlog/working/1.27.0/harness-lock-reaper.md
  `verify:file packages/opencode/src/nocowboy/workspace/file-lock.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/file-lock.test.ts`
  `verify:typecheck`
- ⬜ Harness timerfd leak
  > > Релиз v1.27.0 (P0). Простаивающий TUI накапливает мёртвые таймеры и дескрипторы, съедает ядро и гигабайты RSS — это и дало memory pressure, зависший kwin и мёртвый локскрин.
  >
  > ## Контекст
  >
  > Замер живого TUI (26 минут работы): 4729 fd = 1572 `timerfd` + 1564 `eventpoll`
  > + 1564 `eventfd`; из выборки таймеров 664 disarmed / 1 armed. Мёртвые timerfd не
  > закрываются и копятся ~1 триплет в секунду (1564 триплета / 1560 с). CPU 88–92
  > тика за 2 с = 44–46 % ядра на «простаивающем» TUI, 427 voluntary context
  > switch/с (поллинг ~2.3 мс по тысячам дескрипторов), RSS 3.3 ГБ. Два открытых
  > инстанса — ~1 ядро и ~5 ГБ постоянно.
  >
  > В журнале прошлого boot: kwin_wayland «The main thread was hanging temporarily»
  > (08:12:55), systemd-journald «Under memory pressure» (08:15:42 и 08:15:59),
  > журнал обрывается в 08:21:04. Паники, OOM-kill и ресета i915 нет.
  >
  > Свежий замер этой сессии: рабочий TUI после ~80 минут — 11 656 fd / 3 880
  > `timerfd`, RSS 6.2 ГБ.
  >
  > **Исключено замерами** (не гипотезы):
  >
  > | Кандидат | Результат |
  > |---|---|
  > | headless `nocowboy serve`, 100 с | 4 fd, 0 timerfd, rss 8 МБ |
  > | свежий TUI под PTY, пустая сессия, 20 с | 49–50 fd, 11 timerfd, плоско |
  > | Bun: `AbortSignal.timeout` (в т.ч. с `fetch`), ручной `AbortController`, `AbortSignal.any` | плоско |
  > | Bun: `setTimeout`+`clear`, `setInterval`+`clear`, `unref`-интервалы, переармированные таймауты | плоско |
  > | `Effect.timeout` (500 итераций) | плоско |
  > | `Bun.spawn`, `node:child_process.spawn` | плоско; `Bun.spawnSync` +1 fd / 200 вызовов |
  >
  > Значит утечка живёт в TUI-процессе с активной сессией, а не в серверном ядре.
  >
  > ## Что делает
  >
  > 1. Воспроизведение под PTY (`script -qec`) с сессией; бисект по фазам: пустая
  >    сессия → отправка промпта → стрим ответа → плагины сайдбара/прогресса/usage.
  > 2. Мерить на каждой фазе `fd`, `timerfd`, `disarmed` (`/proc/<pid>/fdinfo`,
  >    `it_value (0,0)`).
  > 3. Атрибутировать рост конкретному вызову (`setTimeout`/`setInterval`/
  >    `AbortSignal`/`Effect`), доказав, что он создаётся на событие и не
  >    очищается на своём пути.
  > 4. Фикс: очистка на всех путях (`finally`, early return, throw) **или** один
  >    переиспользуемый таймер вместо таймера на событие. `unref()` освобождением
  >    не считается.
  > 5. Если корень в `@opentui/*` или Bun: pin/upgrade или обход API. Периодический
  >    sweep дескрипторов — запрещён: он маскирует утечку, а не закрывает её.
  >
  > ## Точки кода
  >
  > Кандидаты на осмотр: `packages/opencode/src/nocowboy/roadmap/multi-runner.ts`
  > (heartbeat), `workspace/lease.ts` (heartbeat аренды),
  > `workspace/file-lock.ts` (heartbeat лока), `packages/core/src/util/flock.ts`
  > `startHeartbeat`, TUI-компоненты с `setInterval` (`sidebar`, `worktree-progress`,
  > `usage`). Правило: таймер, созданный внутри тика таймера, не создавать.
  >
  > ## AC
  >
  > - [ ] Зонд 10 минут простоя + стрима: fd не растёт линейно, накопленных `disarmed` timerfd нет, idle CPU < 5 %, RSS плоский.
  > - [ ] Тест: N последовательных acquire/release heartbeat-пути не увеличивают число активных таймеров процесса.
  > - [ ] После фикса бинарь пересобран, `--version` отличается от предыдущего.
  > - [ ] Если корень вне нашего кода — воспроизведение и upstream-issue зафиксированы, пункт закрыт «документировано + обход», а не молчанием.
  >
  > **Priority:** P0
  >
  > **Version при импорте:** v1.27.0
  >
  > ## Связь
  >
  > `multi-instance-low-rss` (бюджет RSS), ADR `docs/adr/2026-11-09-timerfd-leak-and-crash-recovery.md`.
  >
  > Source: docs/backlog/working/1.27.0/harness-timerfd-leak.md
  `verify:file packages/opencode/test/nocowboy/timerfd-leak.test.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/timerfd-leak.test.ts`
  `verify:typecheck`
- ⬜ Harness verify runner generic
  > > Релиз v1.27.0 (P1). Раннер директив — механизм харнесса, а не проект: один движок исполняет `verify[]` по контракту, проект владеет только содержимым директив.
  >
  > ## Контекст
  >
  > Сегодня харнесс находит проектный `scripts/verify-roadmap.ts` и запускает его, то
  > есть семантика проверки (кэш, дедуп, пул, прогресс, fail-fast) живёт в проекте, и
  > каждый проект реализует её по-своему.
  >
  > Замер на соседнем проекте (`pnpm run roadmap:verify -- --all`): 166 фич
  > (6 активных + 160 архивных), 750 директив = 385 `file` + 234 `grep` + 131 `cmd`;
  > 115 уникальных команд; **74 запуска `vitest`/`playwright`**; 94 разных тест-файла,
  > 10 прогоняются повторно (рекорд — `tests/architecture/bits-engine-contract.test.ts`
  > пять раз); `pnpm run build` дважды (кеш по точной строке, поэтому
  > `build` и `build && test:budgets` — разные ключи); `pnpm run db:reset`;
  > `test:e2e:offline`; `test:budgets` = 103+ Playwright-теста. Исполнение —
  > последовательный `for` + `spawnSync`, без fail-fast, прогресс только в stderr.
  > Замер прогона: 14+ минут, 158/166 заголовков, 56/117 команд, 0 падений, 293 КБ лога.
  >
  > В этом репозитории та же болезнь была в меньшем масштабе: 272 `test`-директивы по
  > 214 уникальным файлам; пул и кэш уже дали `2:22` вместо 14+ минут (`1a21809e07`),
  > но движок по-прежнему проектный.
  >
  > ## Что делает
  >
  > 1. **Generic-раннер в харнессе.** Читает merged roadmap, исполняет
  >    `file/grep/test/cmd/typecheck`, держит контракт: порядок вывода, `FAIL <id>`,
  >    exit 1 при любом падении, `--changed` / `--all` / `--fail-fast`, `--jobs`
  >    (default 4 — ширина изоляции тестов).
  > 2. **Канонический ключ кэша.** `npx` ≡ `pnpm exec` ≡ `bun run`;
  >    `node scripts/x.mjs` ≡ объявленный `pnpm run <name>`; нормализация пробелов.
  > 3. **Дедуп по разрешённому набору тест-файлов,** а не по строке команды: один
  >    запуск на объединение (шарды), а не 74 запуска.
  > 4. **Пул для независимых `cmd`;** последовательно держать только `build` и
  >    `db:reset` (они пишут на диск целиком).
  > 5. **Прогресс и честная тишина:** на каждую фичу — elapsed; директива, молчащая
  >    > 60 с, печатает heartbeat «выполняется N с»; per-directive timeout с
  >    оверрайдом для `build`/e2e.
  > 6. **Проектный скрипт — обёртка** над движком до подтверждения паритета; удалять
  >    только после «тот же набор фич → тот же вердикт».
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/verify-runner.ts` — новый движок
  > - `scripts/verify-roadmap.ts` (в проекте) — обёртка
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — потребитель движка
  > - `packages/opencode/test/nocowboy/verify-runner.test.ts` — тесты, включая негативную фикстуру
  >
  > ## AC
  >
  > - [ ] Тот же набор директив даёт тот же вердикт по каждой фиче (сравнение с эталоном на фикстуре).
  > - [ ] `FAIL <id>` совпадает с эталоном на негативной фикстуре; exit 1.
  > - [ ] Число запусков команд репортится и падает относительно «одна директива = один процесс» (для набора с повторами — единицы, не 74).
  > - [ ] `vitest` запускается один раз на шард, а не по разу на директиву.
  > - [ ] Директива, молчащая > 60 с, печатает heartbeat, а не висит без вывода.
  > - [ ] `--changed` не запускает `cmd` вне пересечения с диффом.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.27.0
  >
  > ## Связь
  >
  > `harness-audit-cascade` (гейт последовательности исполняется этим же движком), ADR `docs/adr/2026-11-09-audit-demotion-cascade.md`.
  >
  > Source: docs/backlog/working/1.27.0/harness-verify-runner-generic.md
  `verify:file packages/opencode/src/nocowboy/roadmap/verify-runner.ts`
  `verify:cmd cd packages/opencode && bun test test/nocowboy/verify-runner.test.ts`
  `verify:typecheck`

---
