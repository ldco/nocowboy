# TurnBoundary: drain не блокирует первый LLM-шаг

> Релиз v1.28.0 (P0). Блокирующая цепочка reconcile → merge queue → verify исполняется до модели; из-за неё 14 ноября run молчал 10 минут.

## Контекст

`session/prompt.ts` (5307 строк, 66 маркеров `nocowboy_change`) внутри одного хода, ДО вызова модели, последовательно исполняет: stale-build stop (`:2939`), `TaskWorktree.reconcile({repair:true})` (`:2972`), drain merge-очереди с batch-review и pre-merge verify (`:3000-3065`), `ItemPipeline.drive` (`:3067`). Лог PM4 `2026-11-14T214922.log`: verify `pnpm run test:unit` шёл 327062 ms, первый LLM-вызов агента не стартовал, воркеры 4 `in_progress` не спавнились, в сессии не было ни строки прогресса.

## Что делает

1. Вынести `:2939-3103` в `nocowboy/session/turn-boundary.ts` за одним контрактом `{root, sessionID, config} → {text: string[], stop?: 'stale'}`.
2. Ядро `prompt.ts` только вызывает стадию и добавляет возвращённый текст в сообщение.
3. Drain не держит первый LLM-шаг: merge/verify идут после первого шага либо в фоне с таймаутом.
4. Каждый блокирующий вызов стадии имеет deadline.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/session/prompt.ts` — блок `:2939-3103`
- новый `packages/opencode/src/nocowboy/session/turn-boundary.ts`
- `packages/opencode/test/session/prompt.test.ts` — тест с медленным drain

## AC

- [ ] Первый LLM-вызов хода стартует ≤ 2 с при подставленном медленном drain (тест).
- [ ] Поведение stale-stop, reconcile и merge не меняется: существующие сьюты зелёные.
- [ ] `session/prompt.ts` уменьшается на объём вынесенного блока (значение в structure-аудите падает).
- [ ] У стадии есть таймаут; зависший drain не держит ход бесконечно.

**Priority:** P0

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/session/prompt.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Блокирует `verify-progress-visible`, `turn-end-extract`, `handoff-loop-into-router`, `tool-runtime-extract`. Источник: ADR-028, фаза 1.
