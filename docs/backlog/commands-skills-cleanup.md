# Вычистить дубли/легаси команд и скилов, нормализовать description + when

В tab templates ~40 позиций вперемешку (команды + скилы + MCP-промпты), многие дублируют
друг друга или легаси, description короткие и не поясняют «когда использовать».
Вычистить и нормализовать.

## Что делает
- Вычистить дубли/легаси:
  - sandbox (start/apply/diff/abort + shipped sandbox + sandbox-docker) → одна запись с режимами.
  - ponytail-review / ponytail-audit / ponytail-debt → оставить review, слить audit+debt.
  - ralph-tui-* (4: beads/beads-rust/json/prd) → слить в 1 «tui-design» или удалить.
  - frontend-design + web-design-guidelines → 1 скил (пересечение).
- Нормализовать frontmatter каждой команды/скила: обязательные `description`
  (человеческое «что делает») + `when` (одна строка «когда использовать»).
- Оставить: базовые (init/commit/plan/resume/route/share/verify/mcp/ollama/forget/act/json),
  pipeline, spec-contract, to-spec, backlog-promote, backlog-spec, commitment-review,
  wayfinder, russian-it-law, memory-manager, skill-evaluator.

## Точки кода
- `packages/opencode/src/command/index.ts` — `Command.Info` (схема description).
- `.nocowboy/command/*.md` — проектные команды (frontmatter).
- `packaging/config/command/*.md` и `packaging/config/skills/*` — shipped команды/скилы.
- `packages/opencode/src/skill/discovery.ts` — чтение скилов (поле description).

## AC
- Ни одна пара команд/скилов не дублирует смысл (sandbox одна, ponytail review один, ralph сведён).
- У каждой оставшейся команды/скила заполнены `description` и `when`.
- `nocowboy roadmap generate` / `docs:check` не ломаются после правки frontmatter.