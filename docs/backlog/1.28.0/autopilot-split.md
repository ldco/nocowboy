# session/autopilot.ts 1836 строк: вынести политику и исполнение

> Релиз v1.28.0 (P2). Autopilot совмещает решение о продолжении и запуск шагов.

## Контекст

`session/autopilot.ts` 1836 строк, 33 правки за 14 дней. После выноса судьи в `turn-end.ts` здесь остаются правила параллельности, слоты и исполнение.

## Что делает

1. Разделить политику (правила, лимиты) и исполнение (запуск шагов).
2. Экспорты `Autopilot`, `AUTO_CONTINUE_MAX` сохраняются.
3. Слоты берутся из существующего `slot-pool`.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/nocowboy/session/autopilot.ts`
- `packages/opencode/test/nocowboy/autopilot.test.ts`
- `packages/opencode/test/nocowboy/autopilot-launch.test.ts`

## AC

- [ ] Файл ≤600 строк, политика и исполнение в разных модулях.
- [ ] Оба autopilot-сьюта зелёные без правок.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/autopilot.test.ts
bun run --cwd packages/opencode test test/nocowboy/autopilot-launch.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Зависит от `turn-end-extract`.
