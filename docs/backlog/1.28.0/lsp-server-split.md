# lsp/server.ts 2062 строки: транспорт, состояние и запросы раздельно

> Релиз v1.28.0 (P2). LSP-сервер держит в одном файле транспорт, состояние и обработчики.

## Контекст

`lsp/server.ts` 2062 строки; правила скоупа LSP уже вынесены и покрыты тестом, а сам сервер — нет.

## Что делает

1. Вынести транспорт и состояние из обработчиков.
2. Публичный API LSP сохраняется.
3. Скоуп worktree не меняется.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/lsp/server.ts`
- `packages/opencode/test/nocowboy/lsp-typescript-lightweight.test.ts`

## AC

- [ ] Файл ≤600 строк.
- [ ] LSP-тест зелёный.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/lsp-typescript-lightweight.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим.
