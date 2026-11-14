# i18n-catalog 2518 строк: каталог по доменам

> Релиз v1.28.0 (P2). Каталог локализации — один словарь на 2518 строк, 34 правки за 14 дней.

## Контекст

`cli/cmd/tui/context/i18n-catalog.ts` 2518 строк, 34 правки за 14 дней: каждая новая строка интерфейса правит один огромный объект.

## Что делает

1. Разложить каталог по доменам (session, roadmap, audit, dialogs) и собрать в один экспорт.
2. Ключи и типы не меняются.
3. Гейт i18n остаётся зелёным.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts`
- `packages/opencode/test/nocowboy/i18n.test.ts`
- `packages/opencode/test/nocowboy/i18n-coverage.test.ts`

## AC

- [ ] Ключи каталога идентичны (проверяется i18n-coverage).
- [ ] Файл ≤400 строк, домены ≤200.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/i18n.test.ts
bun run --cwd packages/opencode test test/nocowboy/i18n-coverage.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим.
