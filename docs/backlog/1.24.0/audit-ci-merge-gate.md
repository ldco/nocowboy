# Audit merge gate: audit diff обязателен на каждом merge

## Контекст
Roadmap gate (audit #2) есть, но сам аудит не обязателен. Пока `audit full` не является шагом merge, система остаётся «красивой, но необязательной».

## Что делает
- `audit diff` (changed files + graph zone) в pre-commit/CI и в `worktree finish`.
- `audit full` на merge/release и в audit #2.
- Baseline compare, exit codes (0 clean, 1 new, 2 incomplete), понятный вывод с file:line и repro.
- CI config + runbook; failure actionable.
- Синтетическая новая находка блокирует merge; чистое дерево проходит.

## Точки кода
- `packages/opencode/src/cli/cmd/audit.ts`, `audit/workflow.ts`, `audit/incremental*`
- `.husky/pre-commit`, CI-конфиг проекта
- `packages/opencode/src/nocowboy/roadmap/worktree-runner.ts`/`worktree.ts`
- `packages/opencode/test/nocowboy/audit/workflow/`

## AC
- CI запускает `audit diff` на PR.
- Новая находка блокирует merge; чистое дерево — pass.
- `worktree finish` запускает audit diff.
- audit #2 включает full-прогон.
- Тест с синтетической находкой.

**Priority:** P0
**Version при импорте:** v1.24.0

## Зависимости
`audit-baseline-budget-shrink`, `audit-confidence-gating`.
