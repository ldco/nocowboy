# auto рутится через #route, а не через task

Auto (диспетчер) должен переключаться на нужного primary-агента внутри той же сессии
через `#route`, а не спавнить изолированные субагенты через `task`. Субагент-спавн
зависает и не меняет видимого агента в UI — пользователь вечно видит «auto».

Корень: `auto.txt` в «Routing rules» и «Feature loop» инструктирует
`task(subagent_type: ...)`. Механизм `#route` уже есть: `session/prompt.ts:2843`
(`agentOverride` в `LoopInput`), и `router.txt` его описывает, но auto им не пользуется.

## Что делает
- Переписать `auto.txt`: каскад architect → worker → reviewer идёт как
  последовательность `#route: <agent>`, а не `task(subagent_type)`.
- `task` оставить только для реального параллелизма (2+ независимых потока)
  и изолированного отчёта — как auto.txt и требует.
- Проверить, что `#route` реально передаёт turn с правами/моделью целевого
  агента (worker=dеepseek-v4-flash, reviewer=moonshotai kimi-k3).

## Точки кода
- `packages/opencode/src/agent/prompt/auto.txt` — правило делегирования.
- `packages/opencode/src/session/prompt.ts` — `LoopInput.agentOverride` (#route).
- `packages/opencode/src/nocowboy/agent/index.ts` — регистрация агентов.
- `packages/opencode/src/agent/prompt/router.txt` — описание `#route`.

## AC
- Auto по «сделай фичу» рутится по каскаду через `#route`, не спавнит субагентов.
- Один линейный шаг (edit→test→commit) auto делает сам, без переключений.
- Субагент (`task`) поднимается только при доказанном параллелизме или изоляции.