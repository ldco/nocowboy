# Baseline: единственный источник — транк, union по умолчанию

## Контекст
В 1.23.0 три аудита упали на одном классе ошибки: baseline генерировался в чистом git-worktree, где нет untracked `packaging/mcp-servers/**`. После merge транк видел «новые» находки, а `--update` в worktree вырезал записи для файлов, которых там нет. Сейчас graph baseline 1667, workflow 1799, boundary 4; 17 записей graph — «fixed» по той же причине; `audit full` в транке выходит 1 на 7 packaging-находках.

## Что делает
- Один CLI `audit baseline --graph|--boundary|--workflow` с режимами `--check`, `--update`, `--prune`.
- `--update` по умолчанию union: добавляет новые id и сохраняет записи для файлов, отсутствующих в текущем дереве. Удаление — только `--prune`, с явным отчётом.
- Отказывает в linked worktree (`git rev-parse --show-toplevel` != root), требует запуск в транке и сообщает, какие untracked source roots не видны.
- Регенерирует три baseline в транке; закрывает 17 fixed и 7 packaging-находок.
- Pre-commit/CI проверяет, что baseline не собран в worktree: записи для отсутствующих файлов не удалены.

## Точки кода
- `packages/opencode/src/nocowboy/audit/baseline.ts`
- `scripts/graph-audit.ts`, `scripts/audit-boundary-baseline.json`, `scripts/audit-workflow-baseline.json`
- `packages/opencode/src/nocowboy/audit/workflow.ts`
- `packages/opencode/test/nocowboy/audit/`

## AC
- `audit full` в транке — exit 0, 0 new.
- `--update` в чистом worktree не удаляет packaging-записи; тест на temp-root доказывает union.
- `--prune` удаляет только перечисленные id и печатает отчёт.
- Три baseline согласованы; 17 fixed и 7 packaging закрыты.
- Запуск в linked worktree отказывает с понятной ошибкой.

**Priority:** P0
**Version при импорте:** v1.24.0
