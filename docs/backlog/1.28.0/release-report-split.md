# audit/release-report.ts 1863 строки: рендер отдельно от сбора

> Релиз v1.28.0 (P2). Отчёт релиза смешивает агрегацию данных и форматирование.

## Контекст

`audit/release-report.ts` 1863 строки, 33 правки за 14 дней. Файл вызывается и CLI, и TUI, поэтому любая правка формата затрагивает обе поверхности.

## Что делает

1. Вынести сбор данных и рендер (md/json) в разные модули.
2. Публичная функция отчёта сохраняет сигнатуру.
3. Формат вывода не меняется.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/nocowboy/audit/release-report.ts`
- `packages/opencode/test/nocowboy/audit/release-report.test.ts`

## AC

- [ ] Тест отчёта зелёный; вывод побайтно тот же на фикстуре.
- [ ] Файл ≤600 строк.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/audit/release-report.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим.
