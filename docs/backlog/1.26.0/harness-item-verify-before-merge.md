# Harness item verify before merge

> Релиз v1.26.0. Одна targeted-проверка на rebase-нутом дереве — до merge, а не после.

## Контекст

Сейчас `finish()` в `roadmap/task-worktree.ts`:

- коммитит worktree с `git commit --no-verify` — pre-commit-гейты не запускаются;
- запускает `input.verify` **только если его явно передали**, причём **до rebase**;
- auto-finish в `session/prompt.ts` вызывает `TaskWorktree.finish({ root, id })` без verify;
- делает audit diff (код-аудит) и audit #1 (merge integrity), но не verify фичи;
- audit #2 (`verify-roadmap --all`) запускается только когда прогон drained, то есть в конце.

Итог: item может смержиться без своих `verify`-директив и тестов. Audit #2 поймает
это позже и откроет item заново — но ценой каскада re-open и повторной работы.

Это не отменяет audit #2: он проверяет межфичевые взаимодействия на накопленном
транке. Не хватает **item-level** проверки на том дереве, которое реально ляжет в мастер.

## Что делает

- `finish()` сначала делает `git rebase <current trunk HEAD>` (уже есть), затем
  читает `feature.verify` из `docs/roadmap.json` и прогоняет его в worktree.
- Проверка идёт **после rebase** и **до `merge --ff-only`**: проверяется ровно то
  дерево, которое попадёт в транк.
- Если `feature.verify` пуст или не содержит runnable-директив
  (`hasRunnableVerify`) — merge отклоняется с сообщением «добавь verify».
  Это симметрично audit #2, который уже не промоутит merged item без proof.
- Если verify красный — merge не происходит, trunk не меняется, worktree/branch
  сохраняются для починки.
- Результат пишется в `docs/attestations/verifies/<id>.json`:
  `tree`, `head`, `commands[]` (`cmd`, `exit`, `duration_ms`, `output_sha`),
  `at`, `source` (`finish` | `review`), `skipped_reason` (только при явном waiver).
- Артефакт коммитится вместе с merge-метаданными; `markFeatureMerged` и audit #2
  проверяют, что `verify.tree` совпадает с деревом merge.
- Никакого полного `--all`: только директивы item'а (file/grep/test/typecheck/cmd).
  Бюджет — существующий `verify_timeout_ms`; отмена убивает process group.
- Если review-артефакт уже содержит verify-результаты для того же дерева — не
  прогонять повторно (дедупликация). Иначе — ровно один прогон.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finish`, `commitWorktree`,
  порядок rebase/verify/merge
- `packages/opencode/src/nocowboy/roadmap/verify.ts` — `hasRunnableVerify`
- `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — общий формат proof-артефактов
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — проверка verify-артефакта
- `packages/opencode/src/session/prompt.ts` — auto-finish без ручного verify
- новый `packages/opencode/src/nocowboy/roadmap/verify-artifact.ts`
- тесты: `test/nocowboy/task-worktree.test.ts`, `test/nocowboy/roadmap-verify.test.ts`,
  `test/nocowboy/merge-gate.test.ts`

## AC

- `finish()` прогоняет verify после rebase и до ff-merge; порядок проверяется тестом.
- Красный verify блокирует merge; trunk остаётся на pre-merge commit.
- Item без runnable verify не мержится; сообщение называет файл/фичу и что добавить.
- `verify.tree` совпадает с деревом merge; stale-артефакт отклоняется.
- Auto-finish создаёт verify-артефакт без ручных аргументов.
- Полный `--all` не запускается; тесты фиксируют только targeted-директивы.
- Один verify-прогон на item при совпадении артефакта; тест на дедупликацию.
- Timeout/cancel не оставляют merge и не теряют worktree.
- Typecheck и тесты зелёные.

**Priority:** P1

**Version при импорте:** v1.26.0
