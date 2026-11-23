# Routed-ход: задание доставляется один раз

Передача хода через `#route: <agent>` — это один hop внутри той же сессии.
Hop запускает `runLoop` под target-агентом, и `routedTask` был придуман, чтобы
target получил задание как **user**-сообщение, а не как system block: system
block после assistant-текста предыдущего агента провоцировал дословный echo.

## Что было сломано

`routedMessages` пересобирались на **каждом** шаге `while (true)`:

```ts
[...modelMsgs, { role: "user", content: renderRoutedTask(input.routedTask) }]
```

Первые шаги воркера шли нормально, но после его собственного tool-результата
запрос снова заканчивался «Execute the task below now as your own assignment».
Модель читала это как новую постановку и повторяла тот же tool call. Так как
`agent.steps` не задан, шаговый потолок отсутствовал: воркер мог повторять одно
действие до ручной отмены.

## Что делает

1. **Одна доставка.** `routedTask` добавляется только на первом вызове модели
   hop'а (`step === 1`). Это ровно тот же контракт, что у обычного turn'а:
   user-сообщение персистится один раз и не переотправляется.
2. **Продолжение от результата.** Второй и следующие шаги видят tool-результат
   последним сообщением и продолжают работу, а не начинают её заново.
3. **Анти-echo не тронут.** Задание по-прежнему synthetic user-сообщение без
   строки `#route:` — механизм, которым чинился echo-баг (`renderRoutedTask`).

## Проверка

- `packages/opencode/test/session/prompt-queue.test.ts` — `a routed turn delivers its
  assignment once and then continues from the tool result`: на шаге 1 есть
  `<routed_task>` и последнее сообщение `user`; на шаге 2 `<routed_task>` нет,
  последнее сообщение `tool`, ход завершается текстом worker'а. Тест красный на
  старом коде (`Expected: "tool", Received: "user"`) и зелёный после фикса.
- `packages/opencode/test/nocowboy/session-router.test.ts` — эхо, self-route и
  цепочка каскада не изменились.
- `bun run typecheck` (`tsgo --noEmit`) — exit 0.
