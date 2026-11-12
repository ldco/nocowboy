# Harness timerfd leak

> Релиз v1.27.0 (P0). Простаивающий TUI накапливает мёртвые таймеры и дескрипторы, съедает ядро и гигабайты RSS — это и дало memory pressure, зависший kwin и мёртвый локскрин.

## Контекст

Замер живого TUI (26 минут работы): 4729 fd = 1572 `timerfd` + 1564 `eventpoll`
+ 1564 `eventfd`; из выборки таймеров 664 disarmed / 1 armed. Мёртвые timerfd не
закрываются и копятся ~1 триплет в секунду (1564 триплета / 1560 с). CPU 88–92
тика за 2 с = 44–46 % ядра на «простаивающем» TUI, 427 voluntary context
switch/с (поллинг ~2.3 мс по тысячам дескрипторов), RSS 3.3 ГБ. Два открытых
инстанса — ~1 ядро и ~5 ГБ постоянно.

В журнале прошлого boot: kwin_wayland «The main thread was hanging temporarily»
(08:12:55), systemd-journald «Under memory pressure» (08:15:42 и 08:15:59),
журнал обрывается в 08:21:04. Паники, OOM-kill и ресета i915 нет.

Свежий замер этой сессии: рабочий TUI после ~80 минут — 11 656 fd / 3 880
`timerfd`, RSS 6.2 ГБ.

**Исключено замерами** (не гипотезы):

| Кандидат | Результат |
|---|---|
| headless `nocowboy serve`, 100 с | 4 fd, 0 timerfd, rss 8 МБ |
| свежий TUI под PTY, пустая сессия, 20 с | 49–50 fd, 11 timerfd, плоско |
| Bun: `AbortSignal.timeout` (в т.ч. с `fetch`), ручной `AbortController`, `AbortSignal.any` | плоско |
| Bun: `setTimeout`+`clear`, `setInterval`+`clear`, `unref`-интервалы, переармированные таймауты | плоско |
| `Effect.timeout` (500 итераций) | плоско |
| `Bun.spawn`, `node:child_process.spawn` | плоско; `Bun.spawnSync` +1 fd / 200 вызовов |

Значит утечка живёт в TUI-процессе с активной сессией, а не в серверном ядре.

## Что делает

1. Воспроизведение под PTY (`script -qec`) с сессией; бисект по фазам: пустая
   сессия → отправка промпта → стрим ответа → плагины сайдбара/прогресса/usage.
2. Мерить на каждой фазе `fd`, `timerfd`, `disarmed` (`/proc/<pid>/fdinfo`,
   `it_value (0,0)`).
3. Атрибутировать рост конкретному вызову (`setTimeout`/`setInterval`/
   `AbortSignal`/`Effect`), доказав, что он создаётся на событие и не
   очищается на своём пути.
4. Фикс: очистка на всех путях (`finally`, early return, throw) **или** один
   переиспользуемый таймер вместо таймера на событие. `unref()` освобождением
   не считается.
5. Если корень в `@opentui/*` или Bun: pin/upgrade или обход API. Периодический
   sweep дескрипторов — запрещён: он маскирует утечку, а не закрывает её.

## Точки кода

Кандидаты на осмотр: `packages/opencode/src/nocowboy/roadmap/multi-runner.ts`
(heartbeat), `workspace/lease.ts` (heartbeat аренды),
`workspace/file-lock.ts` (heartbeat лока), `packages/core/src/util/flock.ts`
`startHeartbeat`, TUI-компоненты с `setInterval` (`sidebar`, `worktree-progress`,
`usage`). Правило: таймер, созданный внутри тика таймера, не создавать.

## AC

- [ ] Зонд 10 минут простоя + стрима: fd не растёт линейно, накопленных `disarmed` timerfd нет, idle CPU < 5 %, RSS плоский.
- [ ] Тест: N последовательных acquire/release heartbeat-пути не увеличивают число активных таймеров процесса.
- [ ] После фикса бинарь пересобран, `--version` отличается от предыдущего.
- [ ] Если корень вне нашего кода — воспроизведение и upstream-issue зафиксированы, пункт закрыт «документировано + обход», а не молчанием.

**Priority:** P0

**Version при импорте:** v1.27.0

## Связь

`multi-instance-low-rss` (бюджет RSS), ADR `docs/adr/2026-11-09-timerfd-leak-and-crash-recovery.md`.
