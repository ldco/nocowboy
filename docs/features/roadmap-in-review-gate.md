# Roadmap: in_review (reviewer) vs merged (audit #2)

## Проблема

Один статус `in_review` смешивал два разных состояния: тикет у reviewer и
тикет уже смержен, но ещё не принят аудитом #2. `worktree finish` писал
`in_review` ДО merge как crash protection, поэтому в UI тикет выглядел «на
проверке», хотя его код ещё лежал в worktree. Это и породило ложные
«In review · N» при живых воркерах.

## Состояния

```
В очереди → В работе → На проверке (reviewer) → Смержено (audit #2) → Завершено
```

| Статус | Значение |
|---|---|
| `planned` | ждёт работы |
| `in_progress` | агент работает |
| `in_review` | тикет передан reviewer, код ещё НЕ в мастере |
| `merged` | код в мастере, аудит #2 ещё не принял |
| `done` | аудит #2 прошёл, пункт заархивирован |

`in_review` и `merged` — не косметические бейджи. Оба остаются в активном
роадмапе и участвуют в `total`, но **не** входят в прогресс (`done/total`).
Verify-директивы исполняются только у `merged` (код уже в транке) и у `done`.

## Переходы

- **`worktree(action="review")`** пишет `in_review` перед запуском
  reviewer. `worktree finish` отказывает тикету, который не был в
  `in_review` (кроме `merged`-retry и `done`, который понижается).
- **`worktree(action="finish")`** после успешного merge пишет `merged`, а не
  `in_review`. Даже если worker поставил `done`, finish понижает статус.
- **PASS аудита #2** — `settleReviews` переводит все `merged` в `done`,
  записывает `review.audit` и `review.completed_at`, архивирует пункты.
- **FAIL аудита #2** — пункты возвращаются в `in_progress`; `failed_at` и
  `audit.ok=false` пишутся в трейл, причина — в `notes`.

Ручной `markFeatureDone` без пройденного аудита не ставит `done`: он
автоматически понижает запись до `merged` (`deferred: true`). Верификатор
(`scripts/verify-roadmap.ts` и `nocowboy roadmap verify`) отдельно проверяет,
что в активном роадмапе нет `done` без `review.audit.ok` — иначе это ложный
положительный результат.

## UI

Вкладка Roadmap показывает две секции:

- **«На проверке · N»** — тикеты у reviewer, worktree жив.
- **«Смержено · N»** — код в мастере, ждёт аудит #2.

Счётчики сходятся:

```
done + in_review + merged + in_progress + queued + blocked = total
```

Прогресс-бар считает только `done`.

## Preflight при «Finish roadmap»

Кнопка `/roadmap` — это не «сразу мержить». Харнесс детерминированно, до
первого хода conductor'а:

1. запускает `reconcile`: ложный `merged` (ветка без собственных коммитов или
   `merged_sha` не в HEAD) возвращается в `in_progress`, настоящий merge
   получает доказательство — `review.merged_sha`;
2. валидирует роадмап (`roadmap/health.ts`): неизвестный статус, дубликат или
   коллизия id, зависимость на несуществующую/мёртвую фичу, цикл зависимостей,
   битая verify-директива — **ошибки**, они блокируют запуск; легаси-трейл,
   пустой title, `done` без аудита — предупреждения;
3. собирает точное состояние: `in_progress`, открытые worktree с числом
   незакоммиченных файлов и коммитов, `in_review`, `merged`;
4. отдаёт это conductor'у блоком `<roadmap-preflight>`: «RESUME FIRST …»,
   запрет начинать planned-работу и запускать аудит/мерж, пока открыта
   незавершённая работа.

Живой run проверяет health перед каждым продолжением: ошибки паузят его
(`auto=false`) и показывают список; ничего не мержится и не аудируется.
Аудит #2 тоже не запускается, пока существует открытый worktree незавершённой
фичи — незаконченная работа всегда идёт первой.

## Аудит-трейл

```json
"review": {
  "started_at": "2026-11-04T00:00:00.000Z",
  "merged_at": "2026-11-04T00:30:00.000Z",
  "merged_sha": "abc1234",
  "attempts": 2,
  "audit": { "ok": true, "at": "2026-11-04T01:00:00.000Z", "head": "abc123" },
  "completed_at": "2026-11-04T01:00:00.000Z"
}
```

Провал сохраняет `failed_at` и `audit.ok=false`; история провалов остаётся в
`notes`.

## Верификация

- `bun test test/nocowboy/archive.test.ts test/nocowboy/roadmap-checklist.test.ts`
- `bun test test/nocowboy/task-worktree.test.ts test/nocowboy/worktree-tool.test.ts`
- `bun test test/nocowboy/roadmap-audit-tool.test.ts test/nocowboy/goal.test.ts`
- `bun test test/cli/tui/roadmap-sidebar.test.tsx`
- `bun run typecheck` — чисто.
