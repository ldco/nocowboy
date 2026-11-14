# Handoff loop, chain guard и hop budget — в router.ts

> Релиз v1.28.0 (P1). Передача хода размазана по prompt.ts; guard и бюджет должны жить рядом с парсером.

## Контекст

`prompt.ts:2024-2526` — цикл передачи хода, chain guard по идентичности сообщений, toast и hop budget; `:3182-3221` — разбор директивы в routed turn; `:5221-5225` — эмит. Парсер и его правила уже в `session/router.ts`, а исполнение — в другом файле.

## Что делает

1. Перенести перечисленные блоки в `session/router.ts` (или `router-chain.ts`, если файл вырастет).
2. Ядро вызывает одну функцию цикла.
3. Ошибки цепочки (MAX_ROUTE_HOPS, pair-guard) остаются видимыми.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/session/prompt.ts`
- `packages/opencode/src/session/router.ts`
- `packages/opencode/test/nocowboy/session-router.test.ts`

## AC

- [ ] MAX_ROUTE_HOPS и pair-guard покрыты тестами и зелёные.
- [ ] `prompt.ts` уменьшается на объём перенесённого.
- [ ] Поведение передачи хода не меняется.

**Priority:** P1

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/session-router.test.ts
bun run --cwd packages/opencode test test/session/prompt.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Зависит от `turn-boundary-extract`.
