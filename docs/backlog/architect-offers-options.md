# Architect предлагает опции, а не действует сразу

Architect по итогу обсуждения (когда решение созрело) НЕ записывает и НЕ действует
сразу — он показывает 3 опции следующего шага через инструмент `suggest`, по
контексту. Одна из типичных опций — «записать тикет в backlog», остальные — по
смыслу разговора.

Механизм `suggest` уже есть: `tool/suggest.ts` → `nocowboy/suggestion/tool`,
зарегистрирован в `tool/registry.ts`, обрабатывается в `session/processor.ts`
(`part.tool === "suggest"`). Architect уже имеет `suggest: "allow"` в правах.

## Что делает
- Инструкция в `architect.txt`: завершать обсуждение тремя вариантами через
  `suggest`, по контексту (примеры наборов):
  - решение принято → «записать тикет в docs/backlog» / «оформить ADR» / «route на worker».
  - вопрос остался → «углубить тему» / «показать альтернативы» / «свериться с кодом».
- НЕ выполнять действие самому — только предложить, пользователь выбирает.
- Добавить `docs/backlog/*.md` в allowed-пути architect (сейчас только `docs/adr/`, `docs/architecture/`).
- Формат тикета — существующий шаблон backlog: H1-заголовок + тело.

## Точки кода
- `packages/opencode/src/agent/prompt/architect.txt` — инструкция завершения.
- `packages/opencode/src/nocowboy/suggestion/tool` — инструмент suggest.
- `packages/opencode/src/nocowboy/agent/index.ts` — регистрация architect + права (allowed-пути).

## AC
- После обсуждения architect заканчивает ответ тремя опциями через suggest, не действует сам.
- При выборе «записать в backlog» пишет тикет в `docs/backlog/<name>.md` в заданном формате.
- Без выбора опции architect НЕ пишет в backlog.
- Число опций — ровно три, по контексту, не шаблонные.