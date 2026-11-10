# Routed-ход доставляет задание один раз

> Релиз v1.26.8 (P0). После `#route: worker` воркер повторял одно и то же действие
> бесконечно: задание переотправлялось на каждом шаге ReAct-цикла.

## Контекст

`packages/opencode/src/session/prompt.ts` собирал `routedMessages` как
`[...modelMsgs, { role: "user", content: renderRoutedTask(input.routedTask) }]`
на **каждом** шаге `while (true)` в `runLoop`.

Обычный user-ход так не работает: сообщение персистится один раз, а следующие
шаги заканчиваются tool-результатом. Здесь же после собственного tool-результата
воркера запрос снова заканчивался императивом «Execute the task below now as
your own assignment». Модель читала задание как новое и повторяла тот же tool
call. `agent.steps` не задан (Infinity), потолка шагов нет — цикл бесконечный.

## Что делает

- Задание routed-хода доставляется ровно один раз — на первом вызове модели в
  hop'е (`input.routedTask && step === 1`).
- Поздние шаги продолжают ReAct от tool-результата, как обычный turn, где
  персистентное user-сообщение никогда не переотправляется.
- Анти-echo свойство сохранено: задание остаётся synthetic **user**-сообщением
  (не system block) и не содержит строки `#route:`.

## Точки кода

- `packages/opencode/src/session/prompt.ts` — единственная точка доставки
  `routedTask`
- `packages/opencode/test/session/prompt.test.ts` — регрессия «assignment once»
  и обновлённый hop-тест

## AC

- [x] На первом шаге routed-хода задание присутствует как user-сообщение.
- [x] На втором шаге `<routed_task>` отсутствует, последнее сообщение — tool-результат.
- [x] Ход завершается финальным текстом target-агента, без повтора tool call.
- [x] Тест падает до фикса и проходит после.
- [x] `session/prompt.test.ts` и `session-router.test.ts` зелёные, `tsgo --noEmit` чистый.

**Priority:** P0

**Version при импорте:** v1.26.8
