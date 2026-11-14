# TurnEnd: судья цели и continuation вне prompt.ts

> Релиз v1.28.0 (P1). Хвост хода (judge, completion audit, human-blocked, continuation) живёт в том же файле, что и вход.

## Контекст

`session/prompt.ts:3378-3500+` содержит судью цели, `RoadmapAudit.runIfDue`, `humanBlockedStop` и решение о продолжении. Из-за этого `prompt.ts` нельзя ни прочитать, ни безопасно править: 76 правок за 14 дней.

## Что делает

1. Вынести в `nocowboy/session/turn-end.ts` с контрактом `{goal, roadmapHealth, audit} → {continue, stop?}`.
2. Ядро вызывает стадию после хода.
3. Никакой логики решения в ядре не остаётся.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/session/prompt.ts` — блок `:3378-3500+`
- новый `packages/opencode/src/nocowboy/session/turn-end.ts`
- `packages/opencode/test/nocowboy/autopilot.test.ts`

## AC

- [ ] Roadmap-complete и human-blocked сценарии покрыты и зелёные.
- [ ] `prompt.ts` уменьшается; решение о продолжении вызывается из одного места.
- [ ] Поведение continuation не меняется.

**Priority:** P1

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/autopilot.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Зависит от `turn-boundary-extract`; блокирует `autopilot-split`.
