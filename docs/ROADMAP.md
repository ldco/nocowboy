# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.24.0

- 🔵 Baseline budget: владелец, причина и обязательное сокращение
  > ## Контекст
  > Baseline уже 1667 + 1799 записей. Ratchet умеет «не расти», но ничто не заставляет сокращать. Через 2–3 релиза это музей легаси: «новых нет» будет означать «мы перестали смотреть».
  >
  > ## Что делает
  > - У каждой baseline-записи есть owner, reason и expires (файл `scripts/audit-baseline-notes.json` или поля записи); запись без причины не принимается.
  > - `audit full` печатает shrink report: fixed id, топ правил, возраст записей.
  > - `audit baseline --update` требует `--reason`; рост без причины — exit 1.
  > - Бюджет на детектор и релизный target (например, −10% записей за релиз); release-check падает при превышении.
  > - План сокращения: какие правила/пакеты дают больше всего записей и что делаем (фикс, allowlist с причиной, удаление правила).
  >
  > ## Точки кода
  > - `packages/opencode/src/nocowboy/audit/baseline.ts`, `ratchet.ts`
  > - `scripts/audit-*-baseline.json`, `scripts/graph-audit.ts`, `scripts/quality-ratchet.ts`
  > - `docs/features/audit-baseline-budget.md`
  >
  > ## AC
  > - Baseline-запись без owner/reason отклоняется.
  > - `--update --reason` принимает рост; `--update` без причины — exit 1.
  > - Shrink report перечисляет fixed id и топ правил.
  > - Релизный бюджет проверяется и падает при превышении.
  > - Тест на temp-baseline.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.24.0
  >
  > ## Зависимости
  > `audit-baseline-trunk-authority`.
  >
  > Source: docs/backlog/working/1.24.0/audit-baseline-budget-shrink.md
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/baseline-control.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/workflow.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-notes.ts`
  `verify:file packages/opencode/src/nocowboy/audit/shrink-report.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-command.ts`
  `verify:file scripts/audit-baseline-notes.json`
  `verify:file docs/features/audit-baseline-budget-shrink.md`
- ⬜ Audit merge gate: audit diff обязателен на каждом merge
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
- 🔵 Confidence gating: hypothesis никогда не блокирует и не создаёт тикет
  > ## Контекст
  > Semantic-находки — hypothesis. Если ratchet или `audit promote` начнут их блокировать/тикетить, получим ложную работу и потеряем доверие. Подтверждение — только adversarial verifier с evidence и repro.
  >
  > ## Что делает
  > - Ratchet блокирует только `confidence=confirmed`; hypothesis идёт в отдельный отчёт.
  > - Adversarial verifier переводит hypothesis→confirmed только с evidence и repro; без этого — rejected.
  > - `audit promote` создаёт тикеты только из confirmed.
  > - `audit full`/report показывает три секции: confirmed, hypothesis, unchecked.
  > - Тест: hypothesis-находка никогда не даёт exit 1 и не создаёт тикет.
  >
  > ## Точки кода
  > - `audit/ratchet.ts`, `audit/workflow.ts`, `audit/tickets.ts`, `audit/semantic/*`, `audit/verify/*`
  > - `packages/opencode/test/nocowboy/audit/workflow/`, `test/nocowboy/audit/semantic/`
  >
  > ## AC
  > - Hypothesis не блокирует (exit 0).
  > - Confirmed блокирует и создаёт тикет.
  > - Rejected не попадает в основной отчёт.
  > - Promote без confirmed отклоняется.
  > - Тест на смешанный набор.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.24.0
  >
  > ## Зависимости
  > `audit-false-positive-containment`.
  >
  > Source: docs/backlog/working/1.24.0/audit-confidence-gating.md
  `verify:test packages/opencode/test/nocowboy/audit/confidence.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/verify/verifier.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/precision/report.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/confidence.ts`
  `verify:file packages/opencode/src/nocowboy/audit/ratchet.ts`
  `verify:file packages/opencode/src/nocowboy/audit/tickets.ts`
  `verify:file packages/opencode/src/nocowboy/audit/verify/verifier.ts`
  `verify:file docs/features/audit-confidence-gating.md`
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
