# Harness item metrics

> Релиз v1.26.5. Метрики по фазам каждого item'а: без них x5/x10 — вера, а не инженерия.

## Контекст

В логах есть `elapsedMs` на каждую команду, но нет агрегата на item. Нельзя ответить:
- сколько занял worker, review, ожидание очереди, merge, audit;
- где простой — модель, провайдер, CPU, конфликт, рестарт;
- даёт ли ширина 8 ускорение или только троттлинг.

По измерению одного батча: 4 item'а ≈ 1.5–2 ч, при этом git-команды merge — секунды (audit-diff ~26 с, level-A ~10 с, rebase ~0.1 с). Значит время уходит в ходы модели и ожидание, но это надо доказать на каждом прогоне.

## Что делает

1. Durable-запись на item: `claimed_at`, `worker_start/end`, `review_start/end`, `approve_at`, `merge_start/end`, `audit_at`, `status`, `attempt`, `blocked_reason`; токены — если доступны.
2. Отсутствующая фаза пишется как `skipped`/`not_run`, а не как 0.
3. Сводка на прогон: throughput (item/час), wall time, p50/p90 по фазам, топ-узкое место.
4. CLI: `nocowboy roadmap metrics [--run <id>] [--json]`.
5. Хранение переживает рестарт; ключ (run, item).

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/` — новый `metrics.ts` (или расширение audit/evidence)
- `packages/opencode/src/nocowboy/session/autopilot.ts` — события фаз
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — merge/audit
- CLI `packages/opencode/src/cli/cmd/roadmap.ts` (файл существует; добавить маршрут `metrics`)

## AC

- [ ] У каждого item'а прогона есть все фазы; пропуски явные.
- [ ] CLI печатает throughput, wall time, p50/p90 по фазам и главное узкое место.
- [ ] Данные переживают рестарт и не путают item'ы между прогонами.
- [ ] `harness-width-8-benchmark.md` использует эти метрики; без метрик ширина не меняется.
- [ ] Нет PII/секретов в метриках.

**Priority:** P0

**Version при импорте:** v1.26.5

## Связь

- `harness-width-8-benchmark.md` — основной потребитель.
- `harness-resource-governor.md` — метрики ожидания тяжёлых команд.
