# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.25.0

- ⬜ Audit adversarial release attestation
  > ## Контекст
  >
  > Release-отчёт 1.24.0 печатает `Adversarial verification: not run`, пока не передан `--attestations`.
  > Механизм есть, но автоматически не наполняется, значит публичный отчёт не доказывает adversarial-проверку.
  >
  > ## Что делает
  >
  > - Сделать adversarial-секцию штатной частью релиза: формат attestations (confirmed/rejected/unverified), генерация/подхват в `packaging/publish.sh` и CI.
  > - Если для confirmed-находок нет вердикта — явный провал или явная пометка, а не тихий «not run».
  > - Формат задокументирован и воспроизводим одной командой.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/release-report.ts`
  > - `scripts/audit-release-report.ts`
  > - `packages/opencode/src/nocowboy/audit/verify/*`
  > - `packaging/publish.sh`, `.github/workflows/`
  >
  > ## AC
  >
  > - Отчёт содержит реальные confirmed/rejected/unverified для confirmed-находок.
  > - Одна команда релиза наполняет секцию без ручного флага (или с задокументированным дефолтом).
  > - Тест на пустые и заполненные attestations; формат описан в docs.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-adversarial-release-attestation.md
- ⬜ Audit confidence signal calibration
  > ## Контекст
  >
  > В 1.24.0 1149 hypothesis против 278 confirmed; после фикса self-import false positive confirmed станет ещё меньше.
  > Аудит есть, но большая часть находок не блокирует; нужно понять, какие правила достойны blocking-статуса.
  >
  > ## Что делает
  >
  > - Откалибровать hypothesis-правила: какие можно поднять до blocking на основании clean-corpus, evidence и adversarial-проверки.
  > - Опубликовать долю confirmed и цель на релиз в release-отчёте.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/confidence.ts`
  > - `packages/opencode/src/nocowboy/audit/precision/*`
  > - `packages/opencode/src/nocowboy/audit/verify/*`
  > - `packages/opencode/src/nocowboy/audit/release-report.ts`
  >
  > ## AC
  >
  > - Ни одно правило с FP > 0 не поднято до blocking.
  > - У каждого поднятого правила есть clean-corpus тест и evidence.
  > - Отчёт печатает долю confirmed и цель; числа сходятся с прогоном.
  > - Есть тест на калибровку (правило без clean-corpus не поднимается).
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-confidence-signal-calibration.md
- ⬜ Audit dead code shrink continuation
  > ## Контекст
  >
  > После 1.24.0 baseline: graph 1359, workflow 1427. Внутри 992 `graph/dead-exports` и 157 `graph/unreachable-symbols`.
  > Цель −10% взята, но абсолютная масса легаси всё ещё велика; без следующего цикла «новых нет» снова станет означать «мы перестали смотреть».
  >
  > ## Что делает
  >
  > - Следующий цикл сокращения dead-exports и unreachable-symbols: реальные исправления и повышение точности правила (public API/entry points, dynamic loading), без удаления используемого кода.
  > - Новый target в бюджете `scripts/audit-baseline-notes.json` с owner/reason/expires и планом сокращения (какие правила/пакеты дают больше всего записей и что делаем).
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/graph.ts`
  > - `packages/opencode/src/nocowboy/audit/baseline-command.ts`
  > - `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`, `scripts/audit-baseline-notes.json`
  > - `packages/opencode/src/nocowboy/audit/shrink-report.ts`
  >
  > ## AC
  >
  > - Baseline уменьшен до зафиксированного target; числа до/после приложены.
  > - Каждая удалённая запись реально больше не возникает (нет prune живых находок).
  > - Публичный API не выпилен ради числа; каждое удаление обосновано.
  > - `audit:budget --release-version <целевая>` проходит; тесты reachability не ослаблены.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-dead-code-shrink-continuation.md
- ⬜ Audit import cycles self-edge false positives
  > ## Контекст
  >
  > В 1.24.0 baseline graph = 1359, из них 207 записей `graph/import-cycles`. Release-отчёт печатает их как confirmed:
  > `packages/core/src/aisdk.ts imports itself`, `.../auth.ts imports itself` и т.д. — это ложные срабатывания (self-edge/самопсевдоним),
  > и они составляют 207 из 278 confirmed. Публичный отчёт сейчас показывает самообман вместо сигнала.
  >
  > ## Что делает
  >
  > - Детекция циклов не считает self-edge (файл импортирует сам себя или свой реэкспорт) циклом.
  > - Настоящий цикл `A → B → A` по-прежнему флагается.
  > - После фикса — честный `audit baseline --prune --reason` для исчезнувших id и перегенерация release-отчёта.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/graph.ts` (`detectImportCycles`)
  > - `packages/opencode/src/nocowboy/knowledge-graph/importer.ts`
  > - `packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  > - `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`
  >
  > ## AC
  >
  > - Self-import не даёт находку; реальный цикл `A → B → A` даёт ровно одну.
  > - Baseline сокращён ровно на исчезнувшие self-edge id (prune с причиной), числа до/после приложены.
  > - В `docs/releases/<version>-audit.md` больше нет строк `imports itself`.
  > - Тесты на оба случая (self-edge и настоящий цикл) в `graph.test.ts`.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-import-cycles-self-edge-false-positives.md
- ⬜ Audit merge gate incremental cache
  > ## Контекст
  >
  > Docs-only коммит выходит за 0.3 с, но коммит с audit-scope кодом — ~25 с на каждый коммит.
  > Это цена обязательного гейта; без кэша она делает pre-commit болезненным и провоцирует обходы.
  >
  > ## Что делает
  >
  > - Инкрементальный кэш находок: ключ — содержимое файла + версия правила/базелайн; корректная инвалидация при изменении кода правила, baseline или зависимостей графа.
  > - Гейт не ослабляется: новые confirmed по-прежнему блокируют.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/merge-gate.ts`
  > - `packages/opencode/src/nocowboy/audit/incremental*.ts`
  > - `scripts/audit-ci.ts`
  >
  > ## AC
  >
  > - Тёплый повторный прогон без изменений < 5 с (реальный замер).
  > - Изменение правила/базы инвалидирует кэш; новые confirmed блокируют.
  > - Кэш не попадает в git и не влияет на baseline.
  > - Тесты на инвалидацию и на отсутствие false-clean.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-merge-gate-incremental-cache.md
- ⬜ Audit release budget scope
  > ## Контекст
  >
  > Бюджет baseline версионно-скоуплен: до целевой версии он informational. Значит «красный» baseline можно пронести
  > через всю линию и увидеть провал только на самом релизе.
  >
  > ## Что делает
  >
  > - Включить enforce на release-ветке / PR к целевой версии (явный `--enforce` в CI), сохранив informational для хотфикс-линий.
  > - Задокументировать правило: когда бюджет блокирует, а когда информирует.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/baseline-command.ts`
  > - `scripts/audit-ci.ts`
  > - `.github/workflows/audit-merge-gate.yml`
  > - `packages/opencode/test/nocowboy/audit/` (baseline tests)
  >
  > ## AC
  >
  > - Хотфикс-версия остаётся informational.
  > - Release-ветка/PR к target падает на перерасходе бюджета.
  > - Тест на обе ветки поведения.
  > - Поведение задокументировано.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-release-budget-scope.md
- ⬜ Audit storybook runtime verification
  > ## Контекст
  >
  > В 1.24.0 удалены 56 `@ts-nocheck` из Storybook-историй. Проверен только `tsgo --noEmit`; рантайм-рендер историй не прогонялся.
  > Typecheck не ловит ошибки, которые проявляются при загрузке/рендере истории.
  >
  > ## Что делает
  >
  > - Добавить smoke-проверку сборки/загрузки историй (storybook build или эквивалент) в CI и/или в документированную команду гейта.
  > - Провал сборки/загрузки блокирует merge.
  >
  > ## Точки кода
  >
  > - `packages/ui` (storybook config/build, `.storybook/`)
  > - `.github/workflows/`
  > - `package.json`
  >
  > ## AC
  >
  > - Команда собирает/загружает истории без ошибок; приложен реальный вывод.
  > - CI/гейт её запускает (или документированный шаг с блокировкой).
  > - Есть регресс-тест/фикстура на сломанную историю.
  > - Поведение описано в docs.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-storybook-runtime-verification.md
- ⬜ Harness merge state integrity
  > ## Контекст
  >
  > Дважды в 1.24.0 (`audit-baseline-budget-shrink`, `audit-ci-merge-gate`) `worktree finish` записал статус `merged`,
  > хотя содержимое ветки не попало в транк: worktree оставался с uncommitted-работой, а в trunk не было файлов.
  > Ошибку нашли вручную. Одна такая запись — ложный `done` после audit #2.
  >
  > ## Что делает
  >
  > - После `finish` проверять инвариант: tip ветки является предком транка, дерево мержа совпадает с деревом ветки, коммит метаданных не единственный.
  > - При провале откатывать metadata-commit, сохранять worktree и branch, не писать `merged`.
  > - Синхронный audit #1 (`worktree finish`) обязан ловить этот класс; добавить негативный тест.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts`
  > - `packages/opencode/test/nocowboy/task-worktree.test.ts`
  >
  > ## AC
  >
  > - Смоделированный «metadata-only merge» не оставляет item в `merged`.
  > - Ветка без контента не проходит finish; транк откатывается.
  > - Есть тест на откат и на успешный реальный merge.
  > - Поведение задокументировано в `docs/features/`.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/harness-merge-state-integrity.md

---
