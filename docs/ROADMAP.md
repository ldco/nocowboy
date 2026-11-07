# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.25.0

- 🔵 Audit import cycles self-reexport policy
  > ## Контекст
  >
  > В baseline 207 записей `graph/import-cycles`; release-отчёт печатает их как confirmed `imports itself`.
  > Проверка исходников: это **не** ложные срабатывания импортёра, а осознанный паттерн `export * as X from "."` / `from "./stem"` — 220 вхождений в src (`auth/index.ts`, `agent/agent.ts:572`, `bus/bus-event.ts:45`, `file/ripgrep.ts:481`). Правило `findImportCycles` (`rules/graph.ts:598-621`) честно видит self-loop и помечает его `confirmed/error`. Итог: 207 из 278 confirmed — шум, который топит реальный сигнал.
  >
  > ## Что делает
  >
  > - Фиксирует политику: self re-export — это namespace-конвенция, а не межмодульный цикл.
  > - Выносит self re-export в отдельное non-blocking правило `graph/self-reexport` (hypothesis/coverage), а `import-cycles` оставляет только циклам между модулями.
  > - Честно prunes 207 записей baseline с reason; настоящий цикл `A → B → A` по-прежнему флагается.
  > - Если решим убирать сам паттерн — это отдельный тикет; здесь только аудит.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/graph.ts` (`findImportCycles`, `GRAPH_RULE_IDS`)
  > - `packages/opencode/src/nocowboy/knowledge-graph/importer.ts`
  > - `scripts/audit-baseline.json`, `scripts/audit-workflow-baseline.json`
  > - `packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  >
  > ## AC
  >
  > - В `graph/import-cycles` больше нет self-записей; реальный `A → B → A` даёт ровно одну.
  > - Self re-export виден явно в отдельной секции/покрытии, не как blocking error.
  > - Baseline сокращён ровно на исчезнувшие 207 id (prune с reason), числа до/после приложены.
  > - В `docs/releases/<version>-audit.md` нет строк `imports itself`.
  > - Тесты: self re-export не цикл; настоящий цикл ловится.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-import-cycles-self-reexport-policy.md
  `verify:file docs/features/audit-import-cycles-self-reexport-policy.md`
  `verify:test packages/opencode/test/nocowboy/audit/graph/graph.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/release-report.test.ts`
- 🔵 Audit mcp hygiene
  > > Релиз v1.25.0. Мёртвый MCP не должен переживать свой пакет.
  >
  > ## Контекст
  >
  > `mcp-minimize` убрал retired-серверы из shipped defaults, но **per-project config и локальные shells остались**.
  > Факт: `PuppetMaster4/.nocowboy/nocowboy.jsonc` всё ещё объявлял `puppetmaster` enabled и указывал на
  > `.../packaging/mcp-servers/puppetmaster/src/index.ts`, которого нет; в `packaging/mcp-servers` лежали
  > 8 retired-shell'ов (constitution, contract-guard, git, hooks, ncp-validator, plugin-registry, ralph, score-engine).
  > Такой сервер «никогда не включается», но выглядит как рабочий — ровно тот класс мёртвых деклараций, который нельзя
  > оставлять.
  >
  > ## Что делает
  >
  > - Проверяет каждый MCP-конфиг (`nocowboy.json`, `.nocowboy/nocowboy.jsonc`): launch path существует, пакет установлен,
  >   enabled-сервер реально стартует (handshake/TCP), retired/duplicate/никогда-не-стартующие — finding.
  > - Удаляет мёртвые декларации с отчётом; для community — lazy start по требованию; default — только `nutausik`.
  > - Проверяет, что `packaging/mcp-servers` не содержит retired-shell'ов.
  > - Чистит PM4-конфиг (уже сделано вручную) и фиксирует это тестом, чтобы регресс не вернулся.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/mcp/{launcher,ports,lifecycle}.ts`
  > - `packages/opencode/src/nocowboy/config/*`, CLI/TUI `/mcp`
  > - `packages/opencode/test/nocowboy/config/shipped-mcp-defaults.test.ts`
  > - `packages/opencode/test/nocowboy/mcp-control.test.ts`
  > - `.nocowboy/nocowboy.jsonc` (проектные конфиги)
  >
  > ## AC
  >
  > - Ни один конфиг не содержит MCP с несуществующим launch path; проверка валит коммит/аудит.
  > - Enabled-сервер стартует; если нет — finding, не тихий disable.
  > - Retired-имена отсутствуют в конфигах и `packaging/mcp-servers`.
  > - PM4-конфиг без `puppetmaster`; `packaging/mcp-servers` пуст; тест на регресс.
  > - Отчёт: список серверов, статус, причина.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-mcp-hygiene.md
  `verify:file docs/features/audit-mcp-hygiene.md`
  `verify:test packages/opencode/test/nocowboy/mcp-audit.test.ts`
  `verify:test packages/opencode/test/nocowboy/mcp-audit-fix.test.ts`
  `verify:test packages/opencode/test/nocowboy/config/shipped-mcp-defaults.test.ts`
- 🔵 Audit merge gate incremental cache
  > ## Контекст
  >
  > `audit/incremental-run.ts` уже содержит persistent `AuditCache`: ключ — содержимое файла + ревизия детекторов,
  > есть `cacheHits/cacheMisses`, `ruleVersion`, `cachePath`. Потребителей нет: `runIncremental` вне модуля не вызывается,
  > а `merge-gate.ts:246` зовёт `runAuditWorkflow` напрямую — отсюда ~25 с на audit-scope коммит. Это не «написать кэш»,
  > а «подключить существующий».
  >
  > ## Что делает
  >
  > - Подключает `AuditCache` к `runAuditWorkflow`/`merge-gate` с корректным ключом (контент + ruleVersion + baseline).
  > - Инвалидирует кэш при изменении правила, baseline или зависимостей графа.
  > - Гейт не ослабляется: новые confirmed по-прежнему блокируют; false-clean запрещён.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/incremental-run.ts`
  > - `packages/opencode/src/nocowboy/audit/merge-gate.ts`
  > - `packages/opencode/src/nocowboy/audit/workflow.ts`
  > - `scripts/audit-ci.ts`
  >
  > ## AC
  >
  > - Тёплый повторный прогон без изменений < 5 с (реальный замер).
  > - Изменение правила/baseline инвалидирует кэш; новые confirmed блокируют.
  > - Кэш не попадает в git и не влияет на baseline.
  > - Тесты на инвалидацию и отсутствие false-clean.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-merge-gate-incremental-cache.md
  `verify:file docs/features/audit-merge-gate-incremental-cache.md`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/workflow-cache.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/merge-gate.test.ts`
- 🔵 Audit release budget scope
  > ## Контекст
  >
  > Бюджет версионно-скоуплен: до целевой версии он informational. Это фикс ревью 1.24.0 — он защищал
  > хотфиксы 1.22.x от падения на бюджете 1.24.0. Побочный эффект: «красный» baseline можно пронести
  > через всю линию и увидеть провал только на релизе.
  >
  > ## Что делает
  >
  > - Включает enforce на release-ветке / PR к целевой версии через явный `--enforce` в CI.
  > - Сохраняет informational для хотфикс-линий.
  > - Документирует точное правило: когда бюджет блокирует, когда информирует.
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
  > - Хотфикс-версия остаётся informational (регресс-тест на 1.22.x/1.23.x).
  > - Release-ветка/PR к target падает на перерасходе.
  > - Тест на обе ветки поведения; правило задокументировано.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-release-budget-scope.md
  `verify:file docs/features/audit-release-budget-scope.md`
  `verify:test packages/opencode/test/nocowboy/audit/graph/baseline-budget.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/merge-gate.test.ts`
  `verify:cmd bun run audit:budget:enforce -- --release-version 1.25.0`
- ⬜ Audit release verifier wiring
  > ## Контекст
  >
  > `audit verify` и `--attestations` уже существуют (`cli/cmd/audit.ts:571-575`, `verify/verifier.ts`),
  > `release-report.ts` уже парсит attestations и печатает confirmed/rejected/unverified.
  > Секция «not run» появляется потому, что `packaging/publish.sh` не вызывает verify и не передаёт файл.
  > Это не новая функциональность, а проводка уже готового механизма.
  >
  > ## Что делает
  >
  > - Release path запускает `audit verify` до генерации отчёта и передаёт attestations в `audit release-report`.
  > - Если для confirmed-находок нет вердикта — релиз падает или отчёт явно помечает это, а не тихо печатает «not run».
  > - Формат attestation-файла задокументирован и воспроизводим одной командой.
  >
  > ## Точки кода
  >
  > - `packaging/publish.sh`
  > - `scripts/audit-release-report.ts`
  > - `packages/opencode/src/cli/cmd/audit.ts` (`verify`, `release-report`)
  > - `packages/opencode/src/nocowboy/audit/release-report.ts`
  > - `.github/workflows/`
  >
  > ## AC
  >
  > - Release-отчёт содержит реальные confirmed/rejected/unverified для confirmed-находок.
  > - Одна команда релиза наполняет секцию; ручной флаг не обязателен.
  > - Тест на пустые и заполненные attestations; формат описан в docs.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-release-verifier-wiring.md
- ⬜ Audit scope non-code assets
  > ## Контекст
  >
  > `NON_CODE_EXTENSIONS` (`capability.ts:112-125`) исключает из аудита css, html, json, md, yaml.
  > Значит стили, дизайн, конфиги, DevOps и документация невидимы по построению — «полный аудит» физически
  > не может их найти. Это открывает scope для 1.26/1.27, не добавляя LLM.
  >
  > ## Что делает
  >
  > - Добавляет в audit scope ассеты с детерминированными детекторами:
  >   CSS (hardcoded colors/spacing, `!important`, z-index, unused selectors, design tokens),
  >   HTML (a11y basics: alt/aria/labels, inline handlers),
  >   JSON/YAML (config drift, secrets, CI permissions, package scripts),
  >   MD (broken links, stale references),
  >   Dockerfile/CI, docker-compose, Kubernetes/Helm, nginx/traefik/Caddy/Envoy/HAProxy, Terraform/Ansible, systemd, observability configs (base image pinning, root, TLS, headers, rate limit, permissions, exposed admin, reproducibility),
  >   SQL (destructive migrations, missing indexes — базово),
  >   framework manifests (next.config, svelte.config, nuxt.config, vite.config, astro.config, remix.config, pyproject, go.mod, Cargo.toml, pom.xml, composer.json, Gemfile, .csproj) — как сигналы для StackPack-детекции в 1.26.
  > - Тип без детектора — явно `unchecked`, никогда `clean`.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/capability.ts`
  > - `packages/opencode/src/nocowboy/audit/languages/catalog.ts`
  > - новые `packages/opencode/src/nocowboy/audit/rules/*`
  > - `packages/opencode/src/nocowboy/audit/registry.ts`
  > - тесты в `test/nocowboy/audit/`
  >
  > ## AC
  >
  > - Для каждого типа есть минимум один детектор и fixture bad/good.
  > - Тип без детектора попадает в unchecked, не в clean.
  > - Ни один ассет не игнорируется молча; scope-тест перечисляет типы, включая infra-конфиги (nginx/traefik/k8s/terraform).
  > - Полный прогон остаётся < разумного времени; результаты в общем отчёте.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/audit-scope-noncode-assets.md
- ⬜ Harness merge state integrity
  > ## Контекст
  >
  > Дважды в 1.24.0 (`audit-baseline-budget-shrink`, `audit-ci-merge-gate`) harness записал статус `merged`,
  > хотя содержимое ветки не попало в транк; worktree оставался с работой, а в trunk не было файлов.
  > Инварианты **уже есть**: `evaluateMergeAudit` (`roadmap/task-worktree.ts:365-398`) проверяет `head-is-branch-tip`,
  > `branch-in-trunk-history`, `tree-matches-branch`, `trunk-clean-after-merge` и откатывает транк. Дыра не в аудите,
  > а в переходе состояния: metadata-запись `merged` может произойти без запуска finish/аудита.
  >
  > ## Что делает
  >
  > - Делает `merged` переходом, который требует записанного артефакта merge-аудита, соответствующего HEAD и дереву.
  > - Writer статуса отказывает без артефакта; status-only запись невозможна.
  > - Сохраняет откат транка при провале; worktree/branch не теряются.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts`
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts`
  > - writer статуса roadmap (тот, что пишет `merged`)
  > - `packages/opencode/test/nocowboy/task-worktree.test.ts`
  >
  > ## AC
  >
  > - Смоделированный «metadata-only merge» не оставляет item в `merged`; коммит откатывается.
  > - `merged` без артефакта аудита отклоняется; с артефактом — проходит.
  > - Есть тест на status-only запись и на успешный реальный merge.
  > - Поведение задокументировано в `docs/features/`.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.25.0
  >
  > Source: docs/backlog/working/1.25.0/harness-merge-state-integrity.md

---
