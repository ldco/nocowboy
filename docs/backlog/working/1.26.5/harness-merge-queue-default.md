# Harness merge queue default

> Релиз v1.26.5. Батч мержится через merge-queue: стек проверяется один раз, красный стек бисектится до виновника. Это и есть настоящая межтикетная проверка «не сломали ли друг друга».

## Контекст

`merge-queue.ts` уже реализует стек-верификацию с бисекцией. Его собственный заголовок формулирует ровно ту проблему, о которой говорит пользователь:

> «a failure tells nobody whether the broken item is the one just merged or a neighbour that only breaks when combined with it».

Но путь по умолчанию (`worktree approve` → `finish` по одному) очередь не использует: `finishQueue` вызывается только из действия `worktree(action="queue")`. В итоге:
- межтикетная интеграция проверяется только постфактум (audit #2) или не проверяется;
- каждый merge re-runs verify отдельно (дороже);
- пункт «review the whole batch» ошибочно воспринимается как интеграционное ревью, которым он не является.

Семантический LLM-ревью объединённого диффа остаётся в 1.27.0 (`audit-batch-review.md`). Здесь — детерминированный стек-гейт, который уже написан.

## Что делает

1. После накопления APPROVED item'ов харнесс вызывает `finishQueue` со всеми id в порядке roadmap.
2. Очередь собирает rebase-стек и верифицирует его один раз. Verifier — реальные verify-директивы item'ов стека (или project verifier), а не пустой список: очередь принимает verifier инжектированным, и харнесс обязан передать доказательство.
3. Зелёный стек — все ветки мержатся по порядку.
4. Красный — префиксная бисекция: первый виновник изолируется как `FAIL <id>` с выводом верификатора; зелёный префикс мержится; оставшиеся перестековываются на новый trunk и проверяются снова.
5. Конфликт останавливает очередь и сохраняет все worktree/ветки.
6. Поведение per-item `finish` (audit #1, проверка вердикта, metadata-only re-anchor) сохраняется.
7. Кондуктор не вызывает `finish` на каждый item.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — `runMergeQueue`, `bisectFailingPrefix`
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `finishQueue`, `prepare`, `verify`, `merge`
- `packages/opencode/src/nocowboy/tool/worktree.ts` — `action="queue"`
- `packages/opencode/src/nocowboy/autopilot/autopilot.txt` — шаг merge: очередь, не per-item finish

## AC

- [ ] Батч из N APPROVED мержится через очередь; стек-верификация выполняется один раз; N зелёных merge'ей.
- [ ] Verifier стека — реальные verify-директивы item'ов; пустой verifier запрещён и тестируется.
- [ ] Искусственная межтикетная поломка (A меняет контракт, B использует старый) валит стек; бисекция изолирует виновника; зелёный префикс мержится; `FAIL <id>` содержит доказательство.
- [ ] Конфликт останавливает очередь, сохраняет все worktree/ветки и не теряет metadata.
- [ ] Очередь re-anchor'ит вердикт на стек-дерево **после** стек-верификации (как в `finishQueue`); single-item `finish` остаётся строгим и при code drift требует re-review. Тест на оба пути.
- [ ] Audit #2 запускается после опустошения очереди и покрывает все merge'и.
- [ ] Тесты: зелёный стек, красный стек с бисекцией, конфликт, re-anchor.
- [ ] Сценарий «B review → A merge (код) → B finish»: single-item finish не принимает stale молча (требует re-review), очередь re-anchor'ит после стек-верификации. Тест на оба пути обязателен.

**Priority:** P0

**Version при импорте:** v1.26.5

## Связь

- `harness-auto-merge-on-pass.md` — очередь наполняется вердиктами.
- `harness-batch-touch-map.md` — какие item'ы вообще стоит ставить рядом.
- `docs/backlog/1.27.0/audit-batch-review.md` — семантический слой поверх стек-гейта.
