# Harness: mDNS-листенер не останавливается за 10 с под полной нагрузкой сьюта

> Наблюдение 2026-11-12. Полный сьют `packages/opencode` даёт ровно одно падение —
> `server/httpapi-mdns.test.ts`; изолированно файл зелёный. Пока это не атрибутировано,
> любой полный прогон выглядит красным, и настоящая регрессия в нём может пройти незамеченной.

## Контекст

Прогон `bun run test --log /tmp/nocowboy/full-suite.log` (изолированный раннер, 861 файл):

```
[773/861] FAIL server/httpapi-mdns.test.ts (13.2s) [attempt 2/2]
...
861 files | 860 passed | 1 failed | 0 flaky | 692.3s
EXIT=0
```

Текст падения:

```
(fail) HttpApi Server.listen mDNS > publishes for non-loopback hostnames and unpublishes on stop [10122.07ms]
error: timed out stopping mdns listener
    at <anonymous> (packages/opencode/src/util/timeout.ts:9:20)
```

Раннер повторил файл второй раз (`attempt 2/2`) — тот же результат. Изолированно:

```
$ bun test test/server/httpapi-mdns.test.ts     # два прогона подряд
3 pass / 0 fail
3 pass / 0 fail
```

То есть условие воспроизведения — не сам тест, а **полная нагрузка прогона** (773-й файл,
рядом идут другие серверные файлы). Это отличает случай от известного флейка
`sidebar-resize.test.tsx`, который тоже падает только под нагрузкой, но по другой причине.

Первый тест того же файла (`skips publish for loopback hostnames`) и третий
(`scope finalizer unpublishes…`) в падающем прогоне прошли (2 pass / 1 fail).

## Что известно из кода

- Остановка измеряется `withTimeout(listener.stop(true), 10_000, "timed out stopping mdns listener")`
  (`test/server/httpapi-mdns.test.ts:68`). Таймаут относится ко **всему** `stop()`, не только к mDNS.
- `stop()` собирается в `makeStop` (`src/server/server.ts`): `forceClose(state)` и
  `Scope.close(state.scope)` — оба обёрнуты в `Effect.cached(...).pipe(Effect.ignore)`.
- mDNS-финализатор регистрируется в `setupMdns` как `Effect.cached(Effect.sync(() => MDNS.unpublish()))`
  (`src/server/server.ts:201-204`), то есть `unpublish` вызывается один раз, но через scope.
- Сам `MDNS.unpublish()` (`src/server/mdns.ts`) держит **модульное** состояние
  (`let bonjour`), вызывает `bonjour.unpublishAll()` + `bonjour.destroy()` и обнуляет состояние.
- В тесте `bonjour-service` замокан через `mock.module` (`test/server/httpapi-mdns.test.ts:18-31`),
  мок синхронный и мгновенный.

Отсюда проверяемые гипотезы (не выводы):

1. Виснет не mDNS, а `forceClose`/`Scope.close` под нагрузкой: `Bun.serve().stop(true)` ждёт
   незавершённое соединение/сокет, и 10 с кончаются до очистки. Проверять надо по времени
   каждой части `stop()`, а не по общему таймауту.
2. Модульное состояние `mdns.ts` переживает предыдущий тест/инстанс внутри процесса раннера:
   `currentPort === port` делает `publish()` no-op, а `unpublish()` нечего обнулять, если
   прошлый `bonjour` остался в другом инстансе. Проверяется сбросом состояния между тестами.
3. `Effect.cached` + финализатор scope дают второй путь остановки, который ждёт завершения
   первого; под нагрузкой порядок меняется. Проверяется логированием порядка вызовов
   `forceClose` → `Scope.close` → `MDNS.unpublish`.

## Что делать

1. Воспроизвести детерминированно: прогнать файл в условиях нагрузки (соседние серверные
   файлы в одном прогоне) и снять тайминги — `performance.now()` вокруг `forceClose`,
   `Scope.close`, `MDNS.unpublish`, плюс состояние `bonjour`/`currentPort`.
2. Подтвердить или снять каждую гипотезу из списка выше. Гипотеза без замера — не фикс.
3. Закрыть корень: либо остановка не должна ждать мок-mDNS (make it synchronous), либо
   `stop(true)` не должен зависеть от незавершённых соединений, либо модульное состояние
   `mdns.ts` должно сбрасываться на границе инстанса.
4. Увеличить таймаут — **не** фикс. Если остановка законна и просто медленнее под нагрузкой,
   это надо доказать замером и назвать бюджет, а не поднимать число до зелёного.

## Точки кода

- `packages/opencode/test/server/httpapi-mdns.test.ts` — `withTimeout(..., 10_000, ...)`, мок `bonjour-service`.
- `packages/opencode/src/server/server.ts` — `makeStop`, `forceClose`, `setupMdns`, `Scope.addFinalizer`.
- `packages/opencode/src/server/mdns.ts` — модульное состояние `bonjour`/`currentPort`.
- `packages/opencode/src/util/timeout.ts` — источник сообщения о таймауте.

## AC

- [ ] Воспроизведение зафиксировано: команда прогона, шаг файла в очереди и полный лог с `EXIT=`; падение воспроизводится не менее двух раз.
- [ ] Тайминги `forceClose` / `Scope.close` / `MDNS.unpublish` измерены и приложены к отчёту; гипотезы помечены как подтверждённые или снятые.
- [ ] Корень исправлен в коде (не таймаут): полный прогон `bun run test` даёт `0 failed`, а изолированный прогон файла остаётся `3 pass / 0 fail`.
- [ ] Тест фиксирует причину: при подмене условия (например, незавершённое соединение или повторный `publish` того же порта) тест падает до фикса и проходит после.
- [ ] Если корень в `Bun.serve`/`bonjour-service` — воспроизведение и upstream-issue приложены, пункт закрыт «документировано + обход», а не молчанием.

**Priority:** P2

**Version при импорте:** v1.29.0

## Связь

Наблюдение получено при проверке фикса `ae83eaeeeb` (hub hand-back после упавшего хода);
оно не связано с тем изменением и было единственным падением полного сьюта
`861 files | 860 passed | 1 failed`. См. also флейк `sidebar-resize.test.tsx` под нагрузкой.
