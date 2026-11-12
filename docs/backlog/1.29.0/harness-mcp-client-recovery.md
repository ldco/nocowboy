# Harness MCP client recovery

> Релиз v1.29.0 (P1). Мёртвый NUTAUSIK-демон не поднимается сам и не даёт диагностики: сессия, пережившая пересборку бинаря, теряет все `nutausik_*` инструменты до ручного рестарта — включая запись памяти и handoff.

## Контекст

Инцидент 2026-11-12 (эта сессия). Клиент MCP держал соединение с демоном, чей артефакт был заменён пересборкой в 17:23 (`~/.nocowboy/mcp/` — mtime 17:21, установка бинаря 17:23 и 17:27). К 20:29 демона нет:

```
$ ps aux | grep -i nutausik | grep -v grep      # пусто
$ ss -ltnp | grep 9210                          # пусто
```

Каждый вызов `nutausik_*` в этом состоянии возвращает агенту строку
`An error occurred in Effect.tryPromise` — без кода, без причины, без подсказки. Ручной запуск лечит:

```
$ nocowboy mcp list        # 20:31:57 — лениво поднял демон
LISTEN 127.0.0.1:9210  users:(("node-MainThread",pid=1622433))
pid 1622433  node .../proxy-standalone.mjs 9210 ".../nocowboy" __nutausik
pid 1622442  .../nocowboy __nutausik
```

Сразу после этого `memory_add` и `handoff_save` прошли. То есть данные не были «недоступны» — их просто никто не записал, потому что инструмент молчал.

Три причины складываются:

1. **Старт только на границе сессии.** `ensureNutausikRunning` вызывается один раз из `bootstrap.init` (`bootstrap.ts:68`) и из `onSessionCreated`; в середине жизни сессии его не зовёт никто.
2. **Short-circuit по порту.** Внутри — `if (await hasNutausik()) { ... return }` (`nutausik-auto-wire.ts:37-49`); проверка «артефакт новее демона» есть (`McpLifecycle.artifactChanged`), но она срабатывает тоже только при этом вызове. Плюс `FAILED_RETRY_COOLDOWN_MS = 60_000` + `lastFailureAt` (`:29` константа, `:30` переменная, `:49` проверка) — после одной неудачи следующий вызов молчит минуту.
3. **Ошибка вызова проглатывается.** `withClient` (`mcp/index.ts:800-820`) при отсутствии клиента делает `return undefined`, при исключении пишет `log.error` и `Effect.orElseSucceed(() => undefined)`; вызов инструмента идёт через него (`mcp/index.ts:840-845`). Наверх уходит `undefined`, а затем generic-текст Effect вместо `userMessage`.

Смежный, но другой пункт: `harness-error-framework` (H-ERR-01) делает total `normalizeThrown` и zero-leak на границах MCP/tool. Здесь — **recovery**, а не формат ошибки; тикеты не дублируют друг друга.

## Что делает

1. **Один bounded retry на границе вызова.** При ошибке/`undefined` от nutausik-тула — `ensureNutausikRunning()` вызывается заново, с пробитием short-circuit'а: порт отвечает, но `artifactChanged("nutausik", cmd)` → рестарт (эта логика уже есть). Не более одной попытки на вызов и не чаще одного рестарта на сессию в пределах cooldown'а.
2. **Actionable ошибка.** Неудачный retry отдаёт `{ code: "nutausik_unavailable", userMessage }` с correlation id (`sessionID`/`callID`), где `userMessage` называет действие: «NUTAUSIK daemon is not running; run `nocowboy mcp start nutausik` or restart the harness». Строка `Effect.tryPromise` не должна доходить до пользователя ни на одном пути.
3. **Наблюдаемость.** Каждая попытка восстановления — `log.warn` с `pid`/`port`/`reason` и счётчиком попыток; в `/global/health` (или рядом с build identity) видно состояние демона.
4. **Не менять процесс-границу.** Тот же MCP-клиент, тот же демон, тот же порт 9210; никаких вторых прокси.

## Точки кода

- `packages/opencode/src/nocowboy/nutausik-auto-wire.ts` — `ensureNutausikRunning` (37), `FAILED_RETRY_COOLDOWN_MS` (29), `lastFailureAt` (30, проверка 49), `onSessionCreated`
- `packages/opencode/src/nocowboy/nutausik-client.ts` — `hasNutausik`, `callTool` (контракт `{ ok, error: { code } }`)
- `packages/opencode/src/mcp/index.ts` — `withClient` (800-820), `client.callTool` (840-845), построение `s.clients` на старте инстанса
- `packages/opencode/src/nocowboy/bootstrap.ts` — единственный вызов на старте (68)
- `packages/opencode/src/nocowboy/mcp/lifecycle.ts` — `startOne`, `artifactChanged`, sidecar `<name>.build`

## AC

- [ ] Тест: демон убит между двумя вызовами → следующий nutausik-вызов проходит после одного retry и возвращает данные (fake lifecycle, без реального процесса).
- [ ] Тест: retry не удался → пользовательская строка содержит `code` и действие, и нигде не содержит `Effect.tryPromise`.
- [ ] Тест: серия из N вызовов при мёртвом демоне делает не более одного рестарта (счётчик виден в логе), без шторма.
- [ ] Тест: живой демон не рестартуется (регресс: cooldown и short-circuit не превращаются в «перезапуск на каждый вызов»).
- [ ] `cd packages/opencode && bun run test test/nocowboy/nutausik-client.test.ts test/nocowboy/nutausik-auto-wire.test.ts` (второй — новый) и `bun run typecheck` зелёные.

**Priority:** P1

**Version при импорте:** v1.29.0

## Связь

`harness-error-framework` (H-ERR-01, формат и zero-leak ошибок), активный таск `roadmap-nutausik-memory-contract` (id 328: memoryStatus в промпте + блокировка done при недоступной памяти), `nutausik-memory-search-cyrillic` (второй дефект того же инцидента).
