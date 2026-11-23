# Auto рутится через `#route`, а не через `task`

> Generated from docs/roadmap.json — part of NoCowboy verification system.

## Description
Auto (диспетчер) переключает агента ВНУТРИ текущей сессии директивой `#route: <agent>`
и больше не спавнит изолированные субагенты через `task` для шагов каскада
architect → planner → worker → reviewer → auto. Субагент-спавн зависал и не менял
видимого агента в UI.

Механика: `LoopInput.agentOverride` в `session/prompt.ts` применяет модель, вариант,
системный промпт и permission целевого агента к routed-ходу; `session/router.ts`
разбирает директиву (`#route:` и структурированный `handoff`). Цепочка директив
выполняется в одной сессии, ограничена `MAX_ROUTE_HOPS`, self-route и переход на
subagent/hidden-агента не выполняются.

Правила в промптах (обновлено 2026-11-06 — Auto стал чистым диспетчером):
- auto НЕ правит файлы сам: любое изменение кода/теста/конфига/промпта, даже
  опечатка, уходит `#route: worker`;
- auto — хаб каскада: planner → auto → worker → auto → reviewer → auto;
  auto коммитит и обновляет статус, но не реализует;
- `task` — только для доказанного параллелизма (2+ независимых потока) или изоляции.

Протокол `#route` теперь доживает до эффективного промпта при пользовательском
override: `finalizePrompts()` в `nocowboy/agent/index.ts` вызывается после merge
конфига и заново прикрепляет router-протокол, если `<config>/agent/<name>.md`
заменил нативный промпт целиком. Регрессия: `agent-finalize-prompts.test.ts`.

## Key files
- `packages/opencode/src/agent/prompt/auto.txt`
- `packages/opencode/src/agent/prompt/auto.ru.txt`
- `packages/opencode/src/agent/prompt/router.txt`
- `packages/opencode/src/agent/prompt/router.ru.txt`
- `packages/opencode/src/session/prompt.ts`
- `packages/opencode/src/session/router.ts`
- `packages/opencode/test/session/prompt-routing.test.ts`
- `packages/opencode/test/session/prompt-loop-routing.test.ts`
- `packages/opencode/test/nocowboy/auto-route-prompt.test.ts`

## Verification
- Промпты не содержат `task(subagent_type`; каждый шаг каскада достижим через `#route` —
  `auto-route-prompt.test.ts`.
- `#route`-ход идёт под моделью и permission целевого агента — тесты
  «routed turn with the target agent's model and system prompt» /
  «... permissions» в `test/session/prompt-loop-routing.test.ts`.
- Каскад выполняется в одной сессии, без дочерних сессий — тест
  «prompt runs a hub cascade in the same session, without subagent sessions».
- typecheck: `bun run --cwd packages/opencode typecheck` — чисто.
