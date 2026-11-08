# Harness auto merge on PASS

> Релиз v1.26.5. APPROVED-вердикт ревьюера сам ставит item в merge-queue: между «ревью прошло» и «merge пошёл» нет хода модели.

## Контекст

Сейчас approve и finish делает кондуктор отдельным ходом на каждый item. В батче из 4 это четыре последовательных хода модели после того, как все ревью уже закончились. По логам merge-команды занимают секунды (audit-diff ~26 с, level-A ~10 с, rebase ~0.1 с), а хвост «ревью → merge» — десятки минут. Харнесс уже владеет finish; ему не нужен ход модели, чтобы начать merge.

## Что делает

1. `review_verdict APPROVED` для текущего tree автоматически ставит item в глобальную merge-queue.
2. `REJECTED` возвращает item тому же worker'у с findings; в очередь ничего не попадает.
3. Merge-queue сериализует: rebase на текущий trunk, merge-gate, audit #1, fast-forward. Конфликт останавливает очередь, worktree сохраняется.
4. Кондуктор получает событие только на conflict / audit failure / blocked; успешный merge — строка в отчёте, не отдельный ход.
5. Stale verdict (tree изменился после ревью) по-прежнему отказывает; нужен re-review.

## Точки кода

- `packages/opencode/src/tool/review_verdict.ts` — событие APPROVED
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finishQueue`, `finish`, проверка актуальности вердикта
- `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — очередь
- `packages/opencode/src/nocowboy/session/autopilot.ts` — события кондуктору

## AC

- [ ] APPROVED для актуального tree → item merged без хода модели между вердиктом и merge.
- [ ] Порядок merge — порядок очереди; два item'а не мержатся одновременно.
- [ ] Stale verdict отклоняется; требуется re-review.
- [ ] Конфликт сохраняет worktree и перечисляет файлы; force-merge невозможен.
- [ ] Audit #1 выполняется; audit #2 остаётся финальным гейтом.
- [ ] Тесты: два APPROVED подряд мержатся; REJECTED не мержится; stale отклоняется.

**Priority:** P0

**Version при импорте:** v1.26.5

## Связь

- `harness-item-pipeline.md` — вердикт приходит из per-item конвейера.
- `harness-merge-queue-default.md` — очередь должна быть путём по умолчанию.
