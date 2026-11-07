# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.24.0

- 🔵 Adapter conformance: один каталог и обязательный conformance suite
  > ## Контекст
  > Language packs и адаптеры — самые хрупкие места: unanchored matchers ловят комментарии/строки, часть паков не подключена к полному прогону, добавление пака может молча пропустить язык.
  >
  > ## Что делает
  > - Единый каталог: язык → detection, parser capabilities, adapters, rules, coverage.
  > - Conformance suite на каждый пак/адаптер: detection (manifest+extension), parse/definitions/calls, bad/good fixture каждого правила, unsupported coverage.
  > - Rule registry lint: `(language, ruleId)`, semver, scope, fixtures exist, no silent skip.
  > - Добавление пака/адаптера без conformance suite не проходит CI.
  >
  > ## Точки кода
  > - `audit/languages/*`, `audit/capability.ts`, `audit/registry.ts`
  > - `packages/opencode/test/nocowboy/audit/languages/`, `test/nocowboy/audit/contract/`, `test/nocowboy/audit/boundary/`
  >
  > ## AC
  > - Каждый пак/адаптер проходит conformance suite.
  > - Пак без fixtures/правил не регистрируется.
  > - Unsupported coverage явное, не silent.
  > - Registry lint ловит дубли/невалидный semver.
  > - CI-гейт на новый пак.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.24.0
  >
  > Source: docs/backlog/working/1.24.0/audit-adapter-conformance.md
  `verify:test packages/opencode/test/nocowboy/audit/languages/conformance.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/languages/lint.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/conformance.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/conformance-report.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/lint.ts`
  `verify:file packages/opencode/src/nocowboy/audit/languages/catalog.ts`
  `verify:file scripts/audit-conformance.ts`
  `verify:file docs/features/audit-adapter-conformance.md`
- ⬜ Baseline budget: владелец, причина и обязательное сокращение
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
- 🔵 Baseline: единственный источник — транк, union по умолчанию
  > ## Контекст
  > В 1.23.0 три аудита упали на одном классе ошибки: baseline генерировался в чистом git-worktree, где нет untracked `packaging/mcp-servers/**`. После merge транк видел «новые» находки, а `--update` в worktree вырезал записи для файлов, которых там нет. Сейчас graph baseline 1667, workflow 1799, boundary 4; 17 записей graph — «fixed» по той же причине; `audit full` в транке выходит 1 на 7 packaging-находках.
  >
  > ## Что делает
  > - Один CLI `audit baseline --graph|--boundary|--workflow` с режимами `--check`, `--update`, `--prune`.
  > - `--update` по умолчанию union: добавляет новые id и сохраняет записи для файлов, отсутствующих в текущем дереве. Удаление — только `--prune`, с явным отчётом.
  > - Отказывает в linked worktree (`git rev-parse --show-toplevel` != root), требует запуск в транке и сообщает, какие untracked source roots не видны.
  > - Регенерирует три baseline в транке; закрывает 17 fixed и 7 packaging-находок.
  > - Pre-commit/CI проверяет, что baseline не собран в worktree: записи для отсутствующих файлов не удалены.
  >
  > ## Точки кода
  > - `packages/opencode/src/nocowboy/audit/baseline.ts`
  > - `scripts/graph-audit.ts`, `scripts/audit-boundary-baseline.json`, `scripts/audit-workflow-baseline.json`
  > - `packages/opencode/src/nocowboy/audit/workflow.ts`
  > - `packages/opencode/test/nocowboy/audit/`
  >
  > ## AC
  > - `audit full` в транке — exit 0, 0 new.
  > - `--update` в чистом worktree не удаляет packaging-записи; тест на temp-root доказывает union.
  > - `--prune` удаляет только перечисленные id и печатает отчёт.
  > - Три baseline согласованы; 17 fixed и 7 packaging закрыты.
  > - Запуск в linked worktree отказывает с понятной ошибкой.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.24.0
  >
  > Source: docs/backlog/working/1.24.0/audit-baseline-trunk-authority.md
  `verify:test packages/opencode/test/nocowboy/audit/baseline-control.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/baseline-guard.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-command.ts`
  `verify:file packages/opencode/src/nocowboy/audit/baseline-guard.ts`
  `verify:file packages/opencode/src/nocowboy/audit/repository.ts`
  `verify:file scripts/audit-baseline-guard.ts`
  `verify:file docs/features/audit-baseline-trunk-authority.md`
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
- ⬜ Confidence gating: hypothesis никогда не блокирует и не создаёт тикет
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
- 🔵 False-positive containment: правило не блокирует без clean corpus
  > ## Контекст
  > В 1.23.0 ревью нашло реальные ложные срабатывания: Python-аннотации (`list[int]`, `Dict | None`), `.js`-спек на TS, generic `Tool.define<…>`, inline `permission`, Nest/`api` receiver. Одно ложное critical убивает доверие быстрее десяти пропусков.
  >
  > ## Что делает
  > - Clean corpus: собственный код + эталонные чистые проекты (FastAPI, Nest, Go, TS, Rust).
  > - Для каждого blocking-правила — clean-corpus test и FP budget: 0 critical на корпусе.
  > - Precision report по правилам: срабатывания, подтверждённые, ложные.
  > - Правило с FP > 0 понижается до hypothesis/coverage и не блокирует merge.
  > - Новые правила проходят adversarial-проверку и clean corpus до регистрации как blocking.
  >
  > ## Точки кода
  > - `packages/opencode/src/nocowboy/audit/rules/*`, `audit/capability.ts`, `audit/registry.ts`
  > - новый `audit/precision/` и `packages/opencode/test/nocowboy/audit/precision/`
  > - `packages/opencode/src/nocowboy/audit/workflow.ts`
  >
  > ## AC
  > - Каждое blocking-правило имеет clean-corpus test.
  > - Известный FP fixture падает на clean corpus.
  > - Precision report строится и печатается.
  > - Правило с FP > 0 не блокирует (downgrade).
  > - CI не пропускает blocking-правило без clean-corpus теста.
  >
  > **Priority:** P0
  > **Version при импорте:** v1.24.0
  >
  > Source: docs/backlog/working/1.24.0/audit-false-positive-containment.md
  `verify:test packages/opencode/test/nocowboy/audit/precision/corpus.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/precision/report.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/precision/registration.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/corpus.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/report.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/policy.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/containment.ts`
  `verify:file packages/opencode/src/nocowboy/audit/precision/registration.ts`
  `verify:file docs/features/audit-false-positive-containment.md`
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
