# roadmap/audit.ts 2885 строк: разложить по фазам аудита

> Релиз v1.28.0 (P2). Аудит завершения — второй по частоте правок файл (50 за 14 дней).

## Контекст

`roadmap/audit.ts` 2885 строк, 50 правок за 14 дней. Внутри смешаны сбор данных, запуск verify по фиче, продвижение статусов и рендер отчёта.

## Что делает

1. Разделить на `audit/collect.ts`, `audit/verify.ts`, `audit/promote.ts`, `audit/report.ts`.
2. Фасад `audit.ts` сохраняет публичные функции.
3. Продвижение статусов остаётся fail-closed.

Не трогать поведение: только перенос кода. Пороги 200/80/15 не меняются.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/audit.ts`
- `packages/opencode/test/nocowboy/audit-command.test.ts`

## AC

- [ ] Публичные функции аудита доступны по прежним именам.
- [ ] Файл-фасад ≤400 строк, каждая часть ≤200.
- [ ] Продвижение merged→done по-прежнему требует PASS verify.

**Priority:** P2

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/audit-command.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

Независим от остальных; выполняется после P0/P1.
