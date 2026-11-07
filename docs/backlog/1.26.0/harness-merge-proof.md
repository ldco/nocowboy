# Harness merge proof

> Релиз v1.26.0. Один proof-артефакт на item: ревью, verify и merge — в одном месте, с одним гейтом.

## Контекст

1.25.0 закрыл state-only merge: `merged` требует
`docs/attestations/merge-audits/<id>.json` и сверяет `head`/`tree`. Это доказывает,
что ветка легла в транк, но не что её одобрили и проверили.

Остались три дыры:

- `approve()`/`finishGate()` проверяют только наличие сессии reviewer'а, а не вердикт.
  REJECTED-reviewer оставляет сессию — item всё равно мержится.
- `finish()` запускает `input.verify` только если его явно передали, причём до rebase.
  Auto-finish передаёт `finish({root, id})` без verify. Item может смержиться без
  своих тестов.
- AC-evidence нигде не фиксируется: нельзя проверить, что каждый AC закрыт.

Плодить три каталога (`reviews/`, `verifies/`, `merge-audits/`) не нужно. Один
артефакт уже есть — расширяем его.

## Что делает

Расширяет `merge-artifact.ts` до версии 2: тот же путь
`docs/attestations/merge-audits/<id>.json`, три секции.

```json
{
  "version": 2,
  "feature": "<id>",
  "review": {
    "verdict": "APPROVED",
    "reviewer": { "agent": "reviewer", "model": "..." },
    "author": { "agent": "worker", "model": "..." },
    "reviewed_tree": "<tree sha>",
    "ac": [{ "id": "AC1", "status": "pass", "evidence": "..." }],
    "checks": [{ "id": "security", "status": "pass", "evidence": "..." }],
    "at": "..."
  },
  "verify": {
    "tree": "<tree sha>",
    "commands": [{ "cmd": "...", "exit": 0, "duration_ms": 1234 }],
    "at": "...",
    "source": "finish"
  },
  "merge": {
    "merged_sha": "...", "head": "...", "tree": "...",
    "checks": [{ "name": "tree-matches-branch", "ok": true }]
  }
}
```

Порядок:

1. Reviewer возвращает структурированный вердикт через tool `review_verdict`.
   Harness пишет секцию `review`; worker писать её не может. `reviewer.model`
   обязан отличаться от `author.model`.
2. `finish()` делает `rebase` на текущий trunk, затем читает `feature.verify` и
   прогоняет его **один раз** на rebase-нутом дереве. Пишет секцию `verify`.
   Если runnable-директив нет — merge отклоняется.
3. `finish()` делает `ff-merge`, запускает `evaluateMergeAudit`, пишет секцию `merge`.
4. `markFeatureMerged`/`markFeatureDone` требуют все три секции; `reviewed_tree`
   и `verify.tree` должны совпадать с деревом merge. `audit #2` в history-режиме
   повторяет проверку для каждого реального merge.
5. `approve()`/`finishGate()` требуют `verdict === "APPROVED"`, все AC
   `pass`/`n/a` с причиной и актуальный `reviewed_tree`. Self-review запрещён.

Что **не** делать: не запускать полный `--all` на item, не добавлять новых агентов,
не создавать отдельные каталоги артефактов, не дублировать verify, если review уже
содержит результат для того же дерева.

`checks[]` в review — минимальный доменный чеклист по изменённым путям
(security/data/ui/infra/deps), без отдельного движка. Новый dependency, schema или
публичный API добавляет в `checks` запись `architect_signoff` с alternatives/rollback.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — схема v2, проверка секций
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `approve`, `finishGate`,
  `finish`: rebase → verify → merge → artifact
- `packages/opencode/src/nocowboy/roadmap/archive.ts` — `markFeatureMerged`/`markFeatureDone`
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — history-проверка proof
- `packages/opencode/src/tool/` — `review_verdict` (только reviewer)
- `packages/opencode/src/agent/prompt/reviewer.ru.txt` / `reviewer.txt`
- `packages/opencode/src/session/prompt.ts` — auto-finish без ручного verify
- тесты: `test/nocowboy/task-worktree.test.ts`, `test/nocowboy/archive.test.ts`,
  `test/nocowboy/roadmap-audit*.test.ts`, `test/nocowboy/merge-artifact.test.ts`

## AC

- REJECTED, отсутствующий, stale (`reviewed_tree` != текущее дерево) и self-review
  вердикты не проходят `approve`/`finishGate`; APPROVED с покрытыми AC проходит.
- `finish()` прогоняет verify после rebase и до ff-merge; красный/пустой verify
  блокирует merge и не трогает trunk.
- `verify.tree`, `review.reviewed_tree` и дерево merge совпадают; stale-артефакт
  отклоняется.
- `markFeatureMerged`/`markFeatureDone` и audit #2 отказывают без полного proof.
- Один verify-прогон на item: результат переиспользуется при совпадении дерева.
- Полный `--all` не запускается; timeout/cancel не оставляют merge.
- Worker не может писать proof-артефакт; reviewer может писать только секцию review.
- Типчек и тесты зелёные.

**Priority:** P1

**Version при импорте:** v1.26.0
