# Вычистка подтверждённо-unreachable кода

Мёртвый код, но строго по reachability-анализу — не «нулевой риск», а «подтверждённый».

## Scope
- Reachability-анализ: найти код без живых импортов/вызовов.
- Удалить **только подтверждённо-unreachable** код + 30 маркеров-призраков `nocowboy_change` внутри `src/nocowboy/`.
- Гейт (headless-харнесс + perf-гейт из backlog) после каждого удаления.

## Out of scope
- `lancedb.ts`, `data-migration*` — это `lancedb-migration.md` (живой код, отдельная задача).
- Перенос TUI (`tui-assembly.md`), `config/*`, `session/*`, `tool/*`.

## Dependencies
- `baseline-freeze.md`, `headless-tui-test-harness.md`, `perf-gate.md` (защита до вычистки).

## Guardrails
- `git diff` каждого удаления — только удаления unreachable, без правок поведения.
- `bun turbo typecheck` зелёный после каждого шага.