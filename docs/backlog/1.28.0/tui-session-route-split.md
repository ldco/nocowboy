# TUI routes/session/index.tsx 2933 строки: панели в компоненты

> Релиз v1.28.0 (P2). Главный экран сессии — самый большой TUI-файл.

## Контекст

`cli/cmd/tui/routes/session/index.tsx` 2933 строки. Внутри экран, панели и диалоги в одном компоненте; любая правка UI тянет весь файл.

## Что делает

1. Вынести панели и диалоги в отдельные компоненты (`component/session/*`).
2. Экран остаётся сборкой.
3. Навигация и контракты клавиш не меняются.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/index.tsx`
- `packages/opencode/test/nocowboy/contracts/08-tui-navigation.contract.test.ts`

## AC

- [ ] Контракт навигации зелёный без правок.
- [ ] Файл ≤800 строк, компоненты ≤200.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/contracts/08-tui-navigation.contract.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим.
