# Harness proof cost metrics

> Релиз v1.26.0. Гейты без замера цены — лозунг. Нужно доказать, что proof chain не убивает скорость и стоимость.

## Контекст

1.25.0 сделал merge-gate дешёвым (тёплый audit gate ~99 ms вместо ~55 s), но метрик
«сколько стоит один принятый item» нет. В 1.26.0 добавляются review-verdict gate и
verify-before-merge; без измерения мы не узнаем, улучшили ли процесс или просто
добавили ещё один прогон на фичу.

`prompt-eval-and-token-budget` (1.26.0) измеряет стоимость промптов, но не стоимость
**merge proof**: сколько раз гоняется verify, сколько item'ов уходит в re-open,
сколько времени item живёт от `in_review` до `merged`.

## Что делает

- Собирает per-item метрики из существующих данных, без нового биллинга:
  - `planned_at`, `started_at`, `review_started_at`, `approved_at`, `merged_at`, `done_at`;
  - `verify_runs` (должно быть 1 при дедупликации), `verify_duration_ms`;
  - `review_duration_ms`, `review_tokens`/`review_cost` (из session usage);
  - `worker_tokens`/`worker_cost`;
  - `audit2_reopened` (0/1) и причина;
  - `merge_gate_cache_hit` (0/1);
  - `missing_proof` (0/1: нет review/verify/merge-артефакта).
- Пишет `docs/audit/merge-metrics.json` (детерминированный, без wall-clock в теле;
  дата — из `--date`) и секцию в `docs/releases/<version>-audit.md`.
- Baseline: первый прогон на 1.25.0 фиксирует «до». 1.26.0 сравнивает «после».
- Порог: стоимость одного принятого item'а не растёт больше чем на согласованный
  процент без явного waiver; `verify_runs > 1` — дефект; re-open rate должен падать.
- Waiver: owner, reason, expires; просроченный waiver снова флагается.
- Метрики попадают в `harness-feature-evidence-report` как секция cost.

## Точки кода

- `packages/opencode/src/nocowboy/session/goal.ts` — timestamps/audit state
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — verify/merge timestamps
- `packages/opencode/src/nocowboy/roadmap/audit.ts` — re-open и proof counts
- `packages/opencode/src/nocowboy/audit/release-report.ts` — секция cost
- новый `packages/opencode/src/nocowboy/roadmap/merge-metrics.ts`
- тесты: `test/nocowboy/merge-metrics.test.ts`, `test/nocowboy/audit/release-report.test.ts`

## AC

- Для каждого roadmap-item собираются все перечисленные метрики; ручного ввода нет.
- Baseline 1.25.0 и сравнение 1.26.0 сохранены; отчёт содержит дельту.
- `verify_runs > 1` без дедупликации флагается как дефект.
- Порог стоимости и waiver с expiry работают; просроченный waiver флагается.
- Метрики появляются в release/audit отчёте и в feature evidence report.
- Тесты на сбор, дельту, waiver, отсутствие данных (не «0», а `unknown`).
- Typecheck/тесты зелёные.

**Priority:** P1

**Version при импорте:** v1.26.0
