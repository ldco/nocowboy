# Пул слотов заполняется до width

> Релиз v1.27.8 (P1). width=8, claims=5, free=3 — пул стоял: admission приходил из `windows[0]` (4 элемента при ready=7).

## Контекст

`poolBatch` передаёт в `stepSlots` `admission = Autopilot.batch(...)`; при наличии зон `batch()` возвращает только `firstTouchWindow` = `map.windows[0]` (`autopilot.ts:577-580`). Инвариант ADR-021 «pool always refills to width» нарушен источником admission.

## Что делает

1. `touch-map.ts`: экспонировать `conflictSet(map)` (adjacency уже строится внутри) — additive, форма `TouchMap` не меняется.
2. Новый `pool-admission.ts`: чистая `selectAdmission({ ready, active, width, conflicts })` — жадный проход по roadmap order, до `width - active.length`, пропуск конфликтующих с активными и уже выбранными.
3. `poolBatch` использует `selectAdmission`; `batch()` остаётся селектором готовых и не меняет контракт для не-пуловых вызовов.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/pool-admission.ts`
- `packages/opencode/src/nocowboy/roadmap/touch-map.ts` (`conflictSet`)
- `packages/opencode/src/nocowboy/session/autopilot.ts` (`poolBatch`)
- `packages/opencode/test/nocowboy/roadmap/pool-admission.test.ts`

## AC

- [ ] При `ready=7`, `free=3` и реальных конфликтах admission заполняет ровно 3 неконфликтующих слота.
- [ ] Два конфликтующих id не выбираются в один шаг; порядок — roadmap order.
- [ ] `free=0` → пусто; без конфликтов → первые `free` по порядку.
- [ ] Существующие `batch()`-тесты зелёные; `autopilot.ts` не вырос по structure-гейту.
- [ ] После шага `active.length === min(width, доступные неконфликтующие)`.

**Priority:** P1

**Version при импорте:** v1.27.8

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/roadmap/pool-admission.test.ts
bun run --cwd packages/opencode test test/nocowboy/slot-pool.test.ts
bun run --cwd packages/opencode test test/nocowboy/autopilot.test.ts
bun run --cwd packages/opencode test test/nocowboy/touch-map.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

ADR-029 раздел 3 (D1). Зависит от `declared-zone-no-noise`.
