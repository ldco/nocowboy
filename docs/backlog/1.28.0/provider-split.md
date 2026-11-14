# provider/provider.ts 2055 строк: каталог, резолв и здоровье раздельно

> Релиз v1.28.0 (P2). Модуль провайдеров смешивает каталог моделей, резолв и статус.

## Контекст

`provider/provider.ts` 2055 строк. Правки каталога и статуса идут в один файл; старт TUI меряет этот путь.

## Что делает

1. Разделить каталог, резолв и статус провайдера.
2. Публичный API `Provider` сохраняется.
3. Стартовый путь не удлиняется.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/provider/provider.ts`
- `packages/opencode/test/nocowboy/provider/model-filter.test.ts`

## AC

- [ ] Файл ≤600 строк.
- [ ] Тест фильтра моделей зелёный.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/provider/model-filter.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим.
