# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.24.0

- 🔵 Audit merge gate: audit diff обязателен на каждом merge
  > ## Контекст
  > Roadmap gate (audit #2) есть, но сам аудит не обязателен. Пока `audit full` не является шагом merge, система остаётся «красивой, но необязательной».
  >
  > ## Что делает
  > - `audit diff` (changed files + graph zone) в pre-commit/CI и в `worktree finish`.
  > - `audit full` на merge/release и в audit #2.
  > - Baseline compare, exit codes (0 clean, 1 new, 2 incomplete), понятный вывод с file:line и repro.
  > - CI config + runbook; failure actionable.
  > - Синтетическая новая находка блокирует merge; чистое дерево проходит.
  >
  > ## Точки кода
  > - `packages/opencode/src/cli/cmd/audit.ts`, `audit/workflow.ts`, `audit/incremental*`
  > - `.husky/pre-commit`, CI-конфиг проекта
  > - `packages/opencode/src/nocowboy/roadmap/worktree-runner.ts`/`worktree.ts`
  > - `packages/opencode/test/nocowboy/audit/workflow/`
  >
  > ## AC
  > - CI запускает `audit diff` на PR.
  > - Новая находка блокирует merge; чистое дерево — pass.
  > - `worktree finish` запускает audit diff.
  > - audit #2 включает full-прогон.
  > - Тест с синтетической находкой.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.24.0
  >
  > ## Зависимости
  > `audit-baseline-budget-shrink`, `audit-confidence-gating`.
  >
  > Source: docs/backlog/working/1.24.0/audit-ci-merge-gate.md
  `verify:test packages/opencode/test/nocowboy/audit/workflow/merge-gate.test.ts`
  `verify:test packages/opencode/test/nocowboy/task-worktree.test.ts`
  `verify:test packages/opencode/test/nocowboy/roadmap-audit-tool.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/merge-gate.ts`
  `verify:file scripts/audit-ci.ts`
  `verify:file .github/workflows/audit-merge-gate.yml`
  `verify:file packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
  `verify:file packages/opencode/src/nocowboy/roadmap/audit.ts`
  `verify:file docs/features/audit-ci-merge-gate.md`
  `verify:file docs/guides/audit-merge-gate.md`
- ⬜ Self-application: аудит на самом NoCowboy как release-артефакт
  > ## Контекст
  > Baseline большой, precision не публикуется. Нет доказательства, что аудит полезен на себе, а не только на фикстурах.
  >
  > ## Что делает
  > - `audit full` на релизе; отчёт: находки по языкам/правилам, confirmed/hypothesis, shrink baseline, FP, найденные adversarial.
  > - Release artifact `docs/releases/<version>-audit.md`.
  > - Цель сокращения baseline и реальные исправленные дефекты (не только «приняли в baseline»).
  > - Публичный отчёт как часть релиза.
  >
  > ## Точки кода
  > - `audit/workflow.ts`, `scripts/audit-*.ts`, `docs/releases/`
  > - CI release job
  >
  > ## AC
  > - Отчёт генерируется и входит в релиз.
  > - Baseline сокращён на целевой процент.
  > - Минимум N реальных дефектов исправлено (не baseline).
  > - Отчёт воспроизводим одной командой.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.24.0
  >
  > ## Зависимости
  > `audit-ci-merge-gate`.
  >
  > Source: docs/backlog/working/1.24.0/audit-self-application-report.md

---
