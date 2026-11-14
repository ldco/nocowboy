# TUI component/prompt/index.tsx 2300 строк: ввод и режимы раздельно

> Релиз v1.28.0 (P2). Компонент ввода совмещает рендер, режимы и историю.

## Контекст

`cli/cmd/tui/component/prompt/index.tsx` 2300 строк. Правки отправки сообщения и режимов идут в один файл, из-за чего регрессии ввода ловятся поздно.

## Что делает

1. Разделить рендер, состояние режимов и историю.
2. Контракт dismiss и отправки сохраняется.
3. Никаких изменений поведения ввода.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx`
- `packages/opencode/test/nocowboy/prompt-dismiss-contract.test.ts`

## AC

- [ ] Контракт dismiss зелёный.
- [ ] Файл ≤600 строк.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/prompt-dismiss-contract.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим.
