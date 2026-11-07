# Harness review verdict gate

> Релиз v1.26.0. `merged` уже доказывает, что ветка легла в транк; он не доказывает, что её кто-то одобрил.

## Контекст

В 1.25.0 `harness-merge-state-integrity` закрыл state-only merge: `merged` требует
`docs/attestations/merge-audits/<id>.json` и сверяет `head`/`tree` с текущим транком.
Это доказывает **факт merge**, но не качество ревью.

Осталась дыра:

- `approve()` в `roadmap/task-worktree.ts` проверяет только наличие сессии reviewer'а
  (`readWorkerSession(root, id, "reviewer")`), а не вердикт.
- `finishGate()` проверяет то же самое.
- Reviewer возвращает `APPROVED | REJECTED` прозой в сообщении; машиночитаемого
  артефакта нет.
- REJECTED-reviewer оставляет сессию, поэтому `approve()` всё равно проходит.
- AC-evidence не фиксируется: нельзя проверить, что каждый AC закрыт.

Это и есть «meat proxy»: диспетчер формально посредник, но система не требует
доказательства, что проверка дала PASS.

## Что делает

- Вводит `docs/attestations/reviews/<id>.json` — артефакт вердикта, привязанный к дереву.
- Reviewer пишет его через отдельный tool (`review_verdict`) или harness фиксирует
  структурированный вызов; worker писать этот артефакт не может.
- Формат:
  - `feature`, `verdict` (`APPROVED` | `REJECTED`), `at`;
  - `reviewer` (agent/model) и `author` (worker model) — модели обязаны различаться;
  - `reviewed_head`, `reviewed_tree`, `base` — точное дерево, которое проверялось;
  - `ac[]`: `id`, `status` (`pass` | `fail` | `n/a`), `evidence`;
  - `commands[]`: `cmd`, `exit`, `output_sha`;
  - `risks[]`, `notes`.
- `approve()` и `finishGate()` требуют:
  - артефакт существует и `verdict === "APPROVED"`;
  - все AC имеют `pass` или явный `n/a` с причиной;
  - `reviewed_tree` совпадает с текущим деревом worktree (stale-артефакт отклоняется);
  - reviewer и author — разные модели (self-review запрещён).
- `markFeatureMerged`/`markFeatureDone` требуют review-артефакт **и** merge-артефакт.
- `audit #2` в `history`-режиме проверяет review-артефакт для каждого реального merge
  (`review.merged_sha`): `reviewed_head` — предок `merged_sha`, verdict APPROVED.
  Отсутствие/REJECTED возвращает item в `in_progress` через обычную remediation ladder.
- Артефакт коммитится вместе с merge-метаданными, как merge-audit.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `approve`, `finishGate`
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — `markFeatureMerged`, `markFeatureDone`
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — history-проверка review-артефакта
- новый `packages/opencode/src/nocowboy/roadmap/review-artifact.ts`
- `packages/opencode/src/tool/` — tool `review_verdict` (только reviewer)
- `packages/opencode/src/agent/prompt/reviewer.ru.txt` / `reviewer.txt`
- `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — общий стиль verify
- тесты: `test/nocowboy/task-worktree.test.ts`, `test/nocowboy/archive.test.ts`,
  `test/nocowboy/roadmap-audit*.test.ts`, `test/nocowboy/review-artifact.test.ts`

## AC

- `approve()` падает без артефакта, с `REJECTED`, со stale `reviewed_tree`,
  с self-review; проходит с APPROVED и покрытыми AC.
- `finishGate()` и `markFeatureMerged` отказывают без review-артефакта.
- `audit #2` возвращает в `in_progress` merged item с отсутствующим/REJECTED
  review-артефактом и печатает `FAIL <id>`.
- Worker не может записать `docs/attestations/reviews/**` (permission-тест).
- Артефакт детерминирован для одного дерева; `reviewed_tree` — единственный
  источник истины о том, что проверялось.
- Тесты на все отказы и на успешный путь; typecheck чистый.

**Priority:** P1

**Version при импорте:** v1.26.0
