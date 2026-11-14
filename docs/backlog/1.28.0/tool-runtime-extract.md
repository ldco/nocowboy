# resolveTools и deadline-обёртки — в tool-runtime.ts

> Релиз v1.28.0 (P1). Резолвинг инструментов и watchdog-обёртки занимают ~390 строк ядра хода.

## Контекст

`prompt.ts:628` (`resolveTools`) и `:602-989` (обёртки deadline/heartbeat) — инфраструктура инструментов внутри файла, который оркестрирует ход. Это мешает читать ход и делает любую правку инструментов рискованной.

## Что делает

1. Вынести в `nocowboy/session/tool-runtime.ts`: резолвинг, deadline, heartbeat.
2. Ядро получает готовый набор инструментов одной функцией.
3. Контракты ошибок (`ToolDeadlineError`) сохраняются.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/session/prompt.ts`
- новый `packages/opencode/src/nocowboy/session/tool-runtime.ts`
- `packages/opencode/test/nocowboy/tool-deadline.test.ts`

## AC

- [ ] Тесты deadline и heartbeat зелёные без правок.
- [ ] `prompt.ts` уменьшается; инструменты резолвятся одной функцией.
- [ ] Поведение таймаутов и отмены не меняется.

**Priority:** P1

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/tool-deadline.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Зависит от `turn-boundary-extract`.
