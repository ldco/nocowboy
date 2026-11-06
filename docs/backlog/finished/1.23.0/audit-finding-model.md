# Аудит-находка: единая модель и реестр правил

## Контекст

Сейчас у проверок нет общего формата результата: `scripts/quality-ratchet.ts`
печатает свои счётчики, `ts-check.ts` отдаёт Map диагностик,
`packages/opencode/src/nocowboy/roadmap/audit.ts` — verdict, `review/*` —
свободный текст. Из-за этого находки нельзя сложить, дедуплицировать между
прогонами, приоритизировать и отдать в roadmap.

Без единой модели любой новый детектор (граф, контракты, семантика) становится
ещё одним несовместимым выводом. Это первый тикет релиза: он задаёт контракт,
на который опираются остальные тикеты.

Харнесс обслуживает любой язык, поэтому модель находки обязана быть
языко-независимой: `language` — часть контракта, а не деталь конкретного
детектора.

## Что делает

- Тип `AuditFinding`: `id`, `language`, `ruleId`, `ruleVersion`, `severity`,
  `confidence` (`confirmed` | `hypothesis`), `detector` (`deterministic` |
  `semantic` | `hybrid`), `path`, `line`, `evidence`, `repro`, `message`.
- Stable id = хэш `language + ruleId + path + symbol`; переживает перезапуск и
  сдвиг строк и не сталкивается между языками.
- Версионируемый реестр правил: `(language, id)`, `version` (semver), `scope`,
  `detector`, `autofixable`; дубликат `(language, id)` и невалидный semver
  отвергаются.
- Неизвестный язык не отбрасывает находку: `language: "unknown"` и явная
  запись в покрытии.
- Дедуп: две находки одного правила на одном символе коллапсируют в одну с
  объединённым evidence.
- Отчёт: JSON, совместимый с SARIF 2.1.0, и текстовый рендер с severity,
  confidence и evidence.
- CLI: `nocowboy audit rules` (каталог правил) и `nocowboy audit report --json`.

## Точки кода

- `packages/opencode/src/nocowboy/audit/finding.ts` — тип, stable id, дедуп.
- `packages/opencode/src/nocowboy/audit/registry.ts` — реестр и валидация.
- `packages/opencode/src/nocowboy/audit/report.ts` — SARIF и текстовый рендер.
- `packages/opencode/src/nocowboy/cli/cmd/audit.ts` — команда.
- `packages/opencode/src/nocowboy/commands.ts` — регистрация команды в CLI.
- `packages/opencode/test/nocowboy/audit/` — тесты модели и отчёта.

## AC

- JSON-схема `AuditFinding` валидирует образец; `report --json` проходит
  SARIF 2.1.0-валидатор в тесте (critical).
- `language` присутствует в каждой находке; реестр ключуется
  `(language, ruleId)`; неизвестный язык сохраняется как `unknown`, а не теряется
  (тест).
- Stable id воспроизводим: одинаковые `language+ruleId+path+symbol` на разных
  прогонах дают один id, разные символы — разные (тест).
- Реестр отвергает дубликат `(language, id)` и невалидный semver (тест).
- Дедуп одного правила на одном символе даёт одну находку с объединённым
  evidence (тест).
- `nocowboy audit rules` печатает каталог, `nocowboy audit report --json` —
  валидный JSON (CLI-тест).
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P0
**Version при импорте:** v1.23.0
