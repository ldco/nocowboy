# Roadmap: In Review is the audit gate

## Проблема

Агент ставил пункт роадмапа в `done` сразу после merge, а аудит #2 запускал
потом. Это перевёрнутый гейт: если аудит падает, пункт уже отмечен завершённым,
прогресс-бар врёт, а «done» приходится откатывать руками. Аудит обязан
разрешать переход в `done`, а не подтверждать его постфактум.

## Состояния

```
В очереди → В работе → На проверке → Завершено
```

| Статус | Значение |
|---|---|
| `planned` | ждёт работы |
| `in_progress` | агент работает |
| `in_review` | merge сделан, аудит #2 ещё не принял |
| `done` | аудит прошёл, пункт заархивирован |

`in_review` — не косметический бейдж. Пункт остаётся в активном роадмапе,
участвует в `total`, но **не** входит в прогресс (`done/total`). Его
verify-директивы входят в аудит #2 наравне с `done`.

## Переходы

- **`worktree(action="finish")`** после успешного merge сам пишет
  `in_review` и коммитит метаданные. Даже если worker поставил `done`, finish
  понижает статус: воркер не решает, прошёл ли аудит.
- **PASS аудита #2** — `settleReviews` переводит все `in_review` в `done`,
  записывает `review.audit = {ok:true, at, head, command}`, ставит
  `review.completed_at` и архивирует пункты.
- **FAIL аудита #2** — пункты возвращаются в `in_progress`, пишутся
  `review.failed_at`, `review.audit = {ok:false, ...}`, а в `notes`
  добавляется строка `Audit #2 FAILED at ...`. Следующий проход продолжает
  работу с этого места.

Ручной `markFeatureDone` без пройденного аудита не ставит `done`: он
автоматически понижает запись до `in_review` (`deferred: true`). Верификатор
(`scripts/verify-roadmap.ts` и `nocowboy roadmap verify`) отдельно проверяет,
что в активном роадмапе нет `done` без `review.audit.ok` — иначе это ложный
положительный результат.

## UI

Вкладка Roadmap показывает секцию **«На проверке · N»** между «В работе» и
«В очереди». Символ — `◐`/`◎` из портируемого набора иконок, цвет — `info`
(синий), чтобы не путать с жёлтым «в работе» и зелёным «завершено». Счётчики
сходятся:

```
done + in_review + in_progress + queued + blocked = total
```

Прогресс-бар по-прежнему считает только `done`.

## Аудит-трейл

```json
"review": {
  "started_at": "2026-11-04T00:00:00.000Z",
  "attempts": 2,
  "audit": { "ok": true, "at": "2026-11-04T01:00:00.000Z", "head": "abc123" },
  "completed_at": "2026-11-04T01:00:00.000Z"
}
```

Провал сохраняет `failed_at` и `audit.ok=false`; история провалов остаётся в
`notes`.

## Верификация

- `bun test test/nocowboy/roadmap-checklist.test.ts test/nocowboy/archive.test.ts`
  — модель счётчиков, `in_review` не считается прогрессом, PASS/FAIL-переходы.
- `bun test test/nocowboy/task-worktree.test.ts` — `finish` оставляет пункт в
  `in_review` и не архивирует его.
- `bun test test/nocowboy/roadmap-audit-tool.test.ts` — аудит продвигает
  `in_review` → `done` на PASS и возвращает в `in_progress` на FAIL.
- `bun run typecheck` — чисто.
