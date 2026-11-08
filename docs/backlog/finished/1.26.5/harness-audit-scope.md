# Harness audit scope

> Релиз v1.26.5. Полный audit #2 — один раз в конце прогона. На dependency-границах — scoped-проверка только новых merge'ей, а не полный `--all` по всем 882 директивам.

## Контекст

Текущий код уже не аудитит после каждого батча: `auditPending` (`session/goal.ts`) запускает audit #2 только когда `merged > 0`, `inReview = 0`, `inProgress = 0` и (`preflight || ready = 0`) — то есть в конце прогона или на dependency-границе (коммит `e1615c07d6`).

Но каждый такой запуск — **полный** `verify-roadmap --all` по всем `done` + `merged`:
- ~571 с на 309 фичах / 882 директивах (handoff 1.25.0);
- 45–61 с — это только code-audit scan (`docs/features/audit-scope-noncode-assets.md`), не весь audit #2.

При нескольких dependency-границах это несколько полных проходов. Плюс `roadmap_audit` отказывает при `in_progress`/`in_review` — правильно для полного прохода, но означает, что аудит нельзя запускать поверх незавершённых item'ов, и его нельзя «просто распараллелить» с воркерами.

## Что делает

1. **Full completion-audit — в конце прогона/релиза.** Проверяет все `done` + `merged`; **только он** промоутит `merged → done`.
2. **Scoped audit на dependency-границе.** Проверяет только фичи, смерженные с прошлого аудита, плюс их объявленные/затронутые dependents (verify-директивы + one-hop). Scope детерминирован и записан в вердикт.
3. **Scoped PASS не промоутит в `done`.** Это ранний сигнал и защита от регрессий; `done` всегда означает, что фичу покрыл полный sweep. Scoped FAIL возвращает/маршрутизирует затронутые фичи.
4. **Отказ при `in_progress`/`in_review` сохраняется.** Пропущенные директивы перечисляются явно; PASS не выдаётся за полный.
5. **Один вердикт на HEAD.** Повторный запуск на том же HEAD не создаёт второй параллельный аудит.
6. **Метрики:** размер scope, длительность, число запусков — чтобы видеть стоимость границ.

## Точки кода

- `packages/opencode/src/nocowboy/session/goal.ts` — `auditPending`, `auditAttemptNeeded`
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — `runIfDue`, scope merged-since-last
- `packages/opencode/src/nocowboy/tool/roadmap-audit.ts` — отказ/force, явные пропуски
- `packages/opencode/src/nocowboy/tool/worktree.ts` — `auditIfDrained`

## AC

- [ ] Full sweep в конце прогона; только он промоутит `merged → done`.
- [ ] На dependency-границе scoped audit покрывает только merged-since-last + dependents; scope записан.
- [ ] Нет полного `--all` на каждой границе; замер показывает сокращение времени.
- [ ] `in_progress`/`in_review` по-прежнему отказ; пропущенные директивы явные.
- [ ] Один вердикт на HEAD; тесты на scope/full/promotion.

**Priority:** P2

**Version при импорте:** v1.26.5

## Связь

- `harness-slot-pool.md` — при `ready > 0` аудит не мешает старту новых item'ов.
- `harness-workspace-lease.md` — запись roadmap под общим trunk-мьютексом.
- `harness-item-metrics.md` — стоимость scope/полного аудита в сводке.
- 1.27.0 `audit-orchestrator.md` / `audit-terminology.md` — канон `completion-audit`; этот тикет — его scope-оптимизация, не дубль.
