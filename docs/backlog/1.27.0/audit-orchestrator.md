# Audit orchestrator

> Релиз v1.27.0. Одна кнопка/команда, которая собирает все домены в один прогон.

## Контекст

Домены будут отдельными модулями. Без оркестратора нет «полного аудита»: нужен один запуск, бюджет,
прогресс, отмена, возобновление, параллельность и единый отчёт.

## Что делает

- **`project-audit`** (кнопка/`audit full --all`, LLM): детерминированные правила + semantic + verifier по всем доменам и StackPack'ам; on demand/release; отчёт `docs/audit/<date>-project-audit.md`; roadmap не меняет.
- **`completion-audit`** (0 LLM): автозапуск после roadmap finish; `verify-roadmap --all` + full scan + агрегация `batch-review` verdicts; отчёт `docs/audit/<date>-completion-audit.md`; промоутит `merged → done`.
- Параллельные домены с ограничением конкурентности; общий бюджет времени/токенов/денег.
- Прогресс по доменам, отмена, resume после падения, инкрементальность.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/orchestrator.ts`
- CLI/TUI, конфиг `audit.orchestrator`
- тесты на бюджет/отмену/resume

## AC

- `project-audit` запускает все домены и пишет `-project-audit.md`; roadmap не меняет.
- `completion-audit` — строго 0 LLM, запускается после roadmap-прогона, агрегирует `batch-review` и пишет `-completion-audit.md`; промоутит только он.
- В `completion-audit` нет нового LLM-прохода; семантику дают `batch-review` (батч) и `project-audit` (release/on-demand).
- Бюджет соблюдается; превышение — управляемая остановка, не зависание.
- Отмена не оставляет битый отчёт; resume продолжает.
- Автозапуск `completion-audit` после roadmap-прогона проверяем.

**Priority:** P1

**Version при импорте:** v1.27.0
