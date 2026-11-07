# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.23.0

- 🔵 Findings → roadmap, ratchet и команда /audit
  > ## Контекст
  >
  > Аудит бесполезен, если его находки не становятся работой и не мешают
  > регрессу. В проекте уже есть две сильные модели: `roadmap/backlog-import.ts`
  > (тикет → roadmap) и `scripts/quality-ratchet.ts` (baseline, «только вниз»).
  > Нужно соединить их с аудитом: confirmed-находка создаёт тикет, а новая
  > находка того же класса блокирует merge.
  >
  > Отдельно фиксируем проблему дублирования: roadmap — источник истины для
  > продуктовой работы; NUTAUSIK task — исполнение конкретного item, а не
  > параллельная доска.
  >
  > ## Что делает
  >
  > - Confirmed-находки создают roadmap item / backlog-doc с repro и severity.
  > - Ratchet: baseline, новые находки блокируют merge, старые не растут.
  > - Команда `/audit` и CLI `nocowboy audit` с режимами `full | diff | rules |
  >   report`; `--language <lang>` фильтрует прогон, отчёт группируется по языкам.
  > - Findings дедуплицируются между прогонами по stable id.
  > - E2E: дефект → находка → item → фикс → находка исчезла.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/backlog-import.ts` — импорт тикетов.
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — аудит и remediation.
  > - `packages/opencode/src/nocowboy/roadmap/remediation.ts` — план исправления.
  > - `packages/opencode/src/nocowboy/audit/baseline.ts`, `ratchet.ts` — ratchet.
  > - `packages/opencode/src/nocowboy/cli/cmd/audit.ts` — CLI.
  > - `packages/opencode/src/nocowboy/commands.ts` — регистрация команды.
  > - `.nocowboy/command/audit.md` — слэш-команда.
  > - `packages/opencode/test/nocowboy/audit/workflow/` — E2E.
  >
  > ## AC
  >
  > - Confirmed-находка создаёт roadmap item / backlog-doc с repro и severity
  >   (тест на фикстуре) (critical).
  > - Ratchet блокирует новые находки и не даёт расти старым (тест).
  > - `/audit` и `nocowboy audit full|diff|rules|report` работают (CLI-тест).
  > - `nocowboy audit report --language py` фильтрует; отчёт группирует находки по
  >   языкам; языки без правил явно перечислены в покрытии.
  > - Findings дедуплицируются между прогонами по stable id (тест).
  > - E2E: дефект → находка → item → фикс → находка исчезла.
  > - `bun run typecheck` и целевые тесты зелёные.
  >
  > **Priority:** P1
  > **Version при импорте:** v1.23.0
  >
  > Source: docs/backlog/working/1.23.0/audit-workflow.md
  `verify:test packages/opencode/test/nocowboy/audit/workflow/workflow.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/workflow/cli.test.ts`
  `verify:file packages/opencode/src/nocowboy/audit/workflow.ts`
  `verify:file packages/opencode/src/nocowboy/audit/ratchet.ts`
  `verify:file packages/opencode/src/nocowboy/audit/tickets.ts`
  `verify:file packages/opencode/src/nocowboy/audit/seen.ts`
  `verify:file packages/opencode/src/nocowboy/audit/semantic/pipeline.ts`
  `verify:file packages/opencode/src/cli/cmd/audit.ts`
  `verify:file .nocowboy/command/audit.md`
  `verify:file scripts/audit-workflow-baseline.json`
  `verify:file docs/features/audit-workflow.md`

---
