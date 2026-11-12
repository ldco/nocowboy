# web-live-instance-attach — веб-клиент к уже работающему инстансу без перезапуска

## Контекст

Пользователь держит открытый TUI (один или несколько, в разных табах и разных
терминалах), в нём идёт работа. Требование: открыть телефон, следить за тем, что
происходит, нажимать кнопки и отправлять промпт — **не перезапуская работающие
инстансы**. Перезапуск ради веба и «второй рантайм» одинаково обесценивают
функционал.

Сейчас это невозможно по трём причинам, подтверждённым кодом:

1. TUI по умолчанию не слушает TCP вообще: транспорт `http://kilo.internal` +
   `createWorkerFetch` (`src/nocowboy/cli/cmd/tui/thread.ts:396-411`). TCP-листенер
   поднимается только при явных `--port`/`--hostname`/`--mdns` — единственная точка
   `src/nocowboy/cli/cmd/tui/worker.ts:172-176` (`rpc.server`).
2. `nocowboy web` поднимает **свой второй сервер** (`src/cli/cmd/web.ts:55`) и к
   существующему процессу не подключается; флага `--attach` в нём нет.
3. Ответить на permission и наблюдать прогон из другого процесса нельзя: pending и
   раннеры живут в памяти — `src/permission/index.ts:152,199-205`,
   `src/session/live-runs.ts`, `src/session/run-state.ts`.

Единственный корректный путь — сделать каждый работающий инстанс **адресуемым**,
чтобы телефон попадал в тот же процесс и те же live-состояния.

## Что делает

- Каждый TUI-инстанс **всегда** поднимает loopback-листенер `127.0.0.1:0`
  (не требует флагов), генерирует одноразовый attach-токен
  (`crypto.randomBytes`) и пишет реестровую запись
  `Global.Path.state/instances/<pid>-<uuid>.json` (права 0600): `pid`, `id`,
  `url`, `port`, `token`, `projectDirs[]`, `sessionIds[]`, `startedAt`,
  `buildId`, `version`.
- Запись удаляется при выходе инстанса (finalizer + SIGTERM/SIGINT/SIGHUP,
  тот же drain-путь, что в `src/cli/cmd/web.ts:86-103`).
- `nocowboy web --attach [--instance <id>]` перестаёт поднимать второй рантайм:
  читает реестр и становится тонким прокси к выбранному живому инстансу
  (единственный живой — выбирается автоматически), отдаёт ту же embedded web UI
  (`src/server/shared/ui.ts`) и проксирует API + SSE на loopback-порт инстанса,
  инжектируя attach-токен.
- `nocowboy instances` печатает живые инстансы (pid, url, проект, сессия,
  время старта) и помечает неадресуемые (запись есть, листенера нет — старый
  бинарь) строкой «требует рестарта».

## Точки кода

- `src/nocowboy/cli/cmd/tui/thread.ts:396-411` — решение о транспорте; теперь
  листенер создаётся всегда, а не только при внешних флагах.
- `src/nocowboy/cli/cmd/tui/worker.ts:172-176` — `rpc.server`; добавить
  attach-режим (loopback:0 + токен) и запись/удаление реестровой записи.
- `src/server/server.ts:88-163,229-254` — `Server.listen`, `NodeHttpServer`,
  `startWithPortFallback`; loopback:0 уже корректно резолвится.
- `src/nocowboy/cli/cmd/tui/last-session.ts:23` — `Global.Path.state`; рядом
  создаётся каталог `instances/`.
- `src/cli/cmd/web.ts:35-105` — `WebCommand`; добавить `--attach`/`--instance`,
  отключить `Server.listen` в attach-режиме.
- `src/server/routes/instance/httpapi/middleware/workspace-routing.ts` — эталон
  прокси-форварда (`HttpClient`, `workspaceProxyURL`) для attach-прокси.
- `src/server/routes/instance/httpapi/handlers/event.ts` — SSE `/event`, который
  прокси обязан гнать без буферизации.

## AC

1. `bun run typecheck` чист; `bun test test/nocowboy/web-live-instance-attach.test.ts` зелёный.
2. Инстанс, запущенный без каких-либо сетевых флагов, создаёт реестровую запись
   с реальным loopback URL и токеном; `nocowboy instances` его показывает.
3. `nocowboy web --attach` к этому инстансу не создаёт нового прогона
   (`LiveRuns.list()` пуст) и не поднимает второй листенер на 4096.
4. Запись из реестра исчезает после `SIGTERM` инстанса; `nocowboy instances` её
   больше не показывает.
5. Инстанс, поднятый старым бинарём (запись без `url`), отображается как
   «требует рестарта» и не роняет `--attach`.
6. e2e-тест двумя процессами: инстанс (temp HOME) + `web --attach`; запрос
   `GET /session` через прокси возвращает сессии инстанса, а не прокси.

**Priority:** P0

**Version при импорте:** 1.29.0
