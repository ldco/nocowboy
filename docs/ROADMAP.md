# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.25.0

- 🔵 Audit release verifier wiring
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
  `verify:file docs/features/audit-release-verifier-wiring.md`
  `verify:test packages/opencode/test/nocowboy/audit/release-verify.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/release-report.test.ts`
- 🔵 Audit scope non-code assets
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
  `verify:file docs/features/audit-scope-noncode-assets.md`
  `verify:test packages/opencode/test/nocowboy/audit/assets/assets-scope.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/assets/assets-detectors.test.ts`
- 🔵 Harness merge state integrity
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
  `verify:file docs/features/harness-merge-state-integrity.md`
  `verify:test packages/opencode/test/nocowboy/task-worktree.test.ts`
  `verify:test packages/opencode/test/nocowboy/archive.test.ts`

---
