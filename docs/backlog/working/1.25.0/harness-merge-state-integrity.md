# Harness merge state integrity

## Контекст

Дважды в 1.24.0 (`audit-baseline-budget-shrink`, `audit-ci-merge-gate`) `worktree finish` записал статус `merged`,
хотя содержимое ветки не попало в транк: worktree оставался с uncommitted-работой, а в trunk не было файлов.
Ошибку нашли вручную. Одна такая запись — ложный `done` после audit #2.

## Что делает

- После `finish` проверять инвариант: tip ветки является предком транка, дерево мержа совпадает с деревом ветки, коммит метаданных не единственный.
- При провале откатывать metadata-commit, сохранять worktree и branch, не писать `merged`.
- Синхронный audit #1 (`worktree finish`) обязан ловить этот класс; добавить негативный тест.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
- `packages/opencode/src/nocowboy/roadmap/audit.ts`
- `packages/opencode/test/nocowboy/task-worktree.test.ts`

## AC

- Смоделированный «metadata-only merge» не оставляет item в `merged`.
- Ветка без контента не проходит finish; транк откатывается.
- Есть тест на откат и на успешный реальный merge.
- Поведение задокументировано в `docs/features/`.

**Priority:** P1

**Version при импорте:** v1.25.0
