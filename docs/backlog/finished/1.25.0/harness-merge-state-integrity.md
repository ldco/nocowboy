# Harness merge state integrity

## Контекст

Дважды в 1.24.0 (`audit-baseline-budget-shrink`, `audit-ci-merge-gate`) harness записал статус `merged`,
хотя содержимое ветки не попало в транк; worktree оставался с работой, а в trunk не было файлов.
Инварианты **уже есть**: `evaluateMergeAudit` (`roadmap/task-worktree.ts:365-398`) проверяет `head-is-branch-tip`,
`branch-in-trunk-history`, `tree-matches-branch`, `trunk-clean-after-merge` и откатывает транк. Дыра не в аудите,
а в переходе состояния: metadata-запись `merged` может произойти без запуска finish/аудита.

## Что делает

- Делает `merged` переходом, который требует записанного артефакта merge-аудита, соответствующего HEAD и дереву.
- Writer статуса отказывает без артефакта; status-only запись невозможна.
- Сохраняет откат транка при провале; worktree/branch не теряются.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
- `packages/opencode/src/nocowboy/roadmap/audit.ts`
- writer статуса roadmap (тот, что пишет `merged`)
- `packages/opencode/test/nocowboy/task-worktree.test.ts`

## AC

- Смоделированный «metadata-only merge» не оставляет item в `merged`; коммит откатывается.
- `merged` без артефакта аудита отклоняется; с артефактом — проходит.
- Есть тест на status-only запись и на успешный реальный merge.
- Поведение задокументировано в `docs/features/`.

**Priority:** P1

**Version при импорте:** v1.25.0
