# Harness merge queue default

> Фича v1.26.5. Батч мержится через merge-queue: стек проверяется один раз, красный стек бисектится до виновника. Это и есть настоящая межтикетная проверка «не сломали ли друг друга».

## Что изменилось

Очередь была написана (`merge-queue.ts`, v1.22.0), но путём по умолчанию не была:
`worktree approve` → `finish` по одному, а `finishQueue` вызывался только из
`worktree(action="queue")`. Теперь очередь — это default merge path после
накопления APPROVED.

1. **Один batched drain.** `drainPending` (`roadmap/auto-merge.ts`) больше не
   мержит по одному: он берёт ВСЕ pending-элементы, упорядочивает батч **по
   roadmap order** (порядок approval не решает порядок rebase — стек
   воспроизводим) и вызывает `finishQueue` один раз. Явный
   `worktree(action="approve")` на turn boundary также входит в ту же очередь
   (`session/prompt.ts`), вместо `finish` на каждый item.
2. **Verifier стека — собственные директивы item'ов.** Новый чистый резолвер
   `stackVerifyCommands` (`roadmap/merge-queue.ts`): project verifier (если
   передан) идёт первым, затем `verify` каждого item'а стека, скомпилированные
   ровно так же, как это делает `finish` (`compileVerify`). Отсутствующая
   фича, некомпилируемая директива (`agent`/`overseer`/`reviewer`) или пустой
   итоговый список — отказ до любого git-действия. Пустой verifier больше не
   считается зелёным стеком.
3. **Префиксная бисекция без изменений.** Красный стек → `bisectFailingPrefix`
   находит первую ветку, которая не стакается; зелёный префикс мержится,
   виновник — `FAIL <id>` с выводом верификатора (`formatQueueFailure`,
   `parseFailureBlocks`-совместимо). Тихая команда (`grep`, `test`) в
   доказательстве называет себя: пустой output заменяется ошибкой, которая
   содержит директиву.
4. **Re-anchor ПОСЛЕ верификации.** `prepareStack` больше не перевешивает
   вердикт: он только ребейзит ветки и запоминает дерево каждой ветки в стеке.
   Очередь вызывает `reanchorReview` для элементов зелёного префикса **после**
   того, как верификатор принял префикс. Ветка, изолированная как `FAIL`,
   сохраняет прежний `reviewed_tree` — её нужно починить и переревьюить.
   Single-item `finish` не тронут: code drift по-прежнему требует re-review.
5. **Конфликт останавливает очередь.** Ничего не форсится: worktree, ветки,
   staging-вердикты и `docs/roadmap.json` остаются на месте, возвращаются
   конфликтующие файлы. Неудачная сборка стека возвращает уже ребейзнутые
   ветки на исходные tip'ы: иначе следующий запуск очереди увидел бы у них
   drift относительно отревьюенных деревьев и отказал бы «stale review» ещё до
   перестройки стека.
6. **Audit #2 после опустошения очереди.** `drainPending` с `sessionID`
   запускает `runIfDue` после drain'а (и пишет durable `audit`-событие), а
   `runIfDue` покрывает все merged-item'ы — как и turn-boundary гейт
   (`RoadmapAudit.runIfDue`) в `session/prompt.ts`. Очередь через
   `worktree(action="queue")` уже вызывала `auditIfDrained`.
7. **Кондуктор не вызывает `finish` на item.** `autopilot.txt` фиксирует
   очередь как default path: один стек, одна верификация, roadmap order,
   `FAIL <id>`, audit #2 после drain'а.

## Точки кода

- `src/nocowboy/roadmap/merge-queue.ts` — `stackVerifyCommands`,
  `stackCommandsFor` (чистый резолвер и префиксный набор команд);
  `runMergeQueue`/`bisectFailingPrefix` не тронуты.
- `src/nocowboy/roadmap/task-worktree.ts` — `finishQueue` резолвит verifier до
  git-работы, гоняет union команд на префикс один раз, re-anchor'ит после
  зелёного префикса; `prepareStack` возвращает деревья стека.
- `src/nocowboy/roadmap/auto-merge.ts` — batched `drainPending` (roadmap
  order, prepend gate всего батча, `verify-failed`/`audit` события, audit #2
  после drain'а).
- `src/session/prompt.ts` — explicit approval входит в очередь, а не в
  per-item `finish`.
- `src/tool/review_verdict.ts` — передаёт `sessionID` в drain и печатает
  `FAIL`/audit verdict.
- `src/nocowboy/autopilot/autopilot.txt` — протокол merge: очередь, не
  per-item finish.
- `src/nocowboy/tool/worktree.ts` — описание `verify` (дополнительный project
  verifier, директивы item'ов всё равно бегут).

## AC → evidence

| # | AC | Evidence |
|---|----|----------|
| 1 | N approved мержатся через очередь; стек-верификация один раз; N зелёных merge'ей | `roadmap-merge-queue.test.ts` → «verifies the stack ONCE and merges N approved items»: `runs === 1`, `merged === [a,b,c]`, счётчик project verifier'а записан ровно один раз (`mark` = 1 строка), у каждого merge-артефакта `review.reviewed_tree === verify.tree === merge.tree` |
| 2 | Verifier — реальные verify-директивы; пустой verifier запрещён и тестируется | `stackVerifyCommands` тесты: «compiles the items' own directives and puts the project verifier first», «refuses an empty verifier…», «refuses an item that is not in the roadmap…»; `finishQueue` тест «refuses a batch whose items declare no runnable verify directives»: `runs === 0`, worktree/ветки/статусы нетронуты |
| 3 | Искусственная межтикетная поломка валит стек; бисекция изолирует; зелёный префикс мержится; `FAIL <id>` с доказательством | `roadmap-merge-queue.test.ts` → «fails a cross-item break…»: каждая ветка зелёная на своём дереве, стек красный, `merged === ["a"]`, `failed === ["b"]`, вывод содержит текст упавшей директивы, `FAIL b` парсится `parseFailureBlocks`; `contract.ts` a в trunk, `user.ts` b нет |
| 4 | Конфликт останавливает очередь, сохраняет все worktree/ветки и metadata | `roadmap-merge-queue.test.ts` → «stops a conflict and keeps every worktree, branch and roadmap status»: worktree a/b живы, `task/a:README.md` = `from a`, правки b на месте, оба review-verdict'а читаются, оба статуса `in_review`, trunk не тронут; повторный запуск сообщает ТОТ ЖЕ конфликт, а не `stale review` (ветки восстановлены) |
| 5 | Очередь re-anchor'ит после верификации; single-item finish строг при code drift; тест на оба пути (B review → A merge (код) → B finish) | «single-item finish refuses code drift…»: `finish` → `stale review` + `changed code since review: a.txt`; «the queue re-anchors the verdict on the verified stack tree…»: `finishQueue(["b"], reanchor)` мержит, артефакт сходится на одном дереве, и оно ≠ исходно отревьюенному. Плюс в кросс-тесте: вердикт виновника НЕ перевешен (`reviewed_tree` = исходный) |
| 6 | Audit #2 после опустошения очереди и покрывает все merge'и | `auto-merge-on-pass.test.ts` → «runs audit #2 after the queue drains, over EVERY merge it landed»: seam вызван один раз, pending пуст, в roadmap оба item'а `merged`, событие `audit` durable и в digest. Turn-boundary путь — `RoadmapAudit.runIfDue` в `session/prompt.ts` (pre-existing), tool-путь — `auditIfDrained` |
| 7 | Тесты: зелёный стек, красный с бисекцией, конфликт, re-anchor | 20 тестов в `roadmap-merge-queue.test.ts`, 13 в `auto-merge-on-pass.test.ts` (включая batched drain FAIL + audit), prompt-контракт в `autopilot.test.ts` |

## Проверка

```bash
cd packages/opencode
bun run test roadmap-merge-queue auto-merge-on-pass touch-map worktree-tool task-worktree.test autopilot.test
bun run typecheck
cd ../..
bun scripts/quality-ratchet.ts
bun scripts/graph-audit.ts
```

Результаты (этот worktree):

```
Running 7 test files with concurrency 4
[1/7] PASS nocowboy/run-autopilot.test.ts (0.8s)
[2/7] PASS nocowboy/autopilot.test.ts (1.4s)
[3/7] PASS nocowboy/touch-map.test.ts (2.4s)
[4/7] PASS nocowboy/roadmap-merge-queue.test.ts (4.5s)
[5/7] PASS nocowboy/auto-merge-on-pass.test.ts (4.8s)
[6/7] PASS nocowboy/worktree-tool.test.ts (3.5s)
[7/7] PASS nocowboy/task-worktree.test.ts (9.0s)
7 files | 7 passed | 0 failed | 0 flaky | 9.8s
```

```
$ tsgo --noEmit
(no output)
```

```
non-null-assertion: 402
... ✅ quality ratchet passed
```

```
✅ graph audit passed: no new findings
```
