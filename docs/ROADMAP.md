# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.9.0 — TUI feature layer, scale and autonomy — variant-A feature assembly, direct config editor, Changed tab and command/skill catalog, perf gate, multi-instance RSS budget, scheduled runs, reliable tool-calling for Chinese models, SQLite vector store

- 🔵 Мульти-инстанс: максимум проектов на одном лэптопе без фриза
  > Задача-цель: запускать как можно больше проектов/сессий NoCowboy на одном лэптопе без
  > зависания. Сейчас лэптоп фризится. Причина составная: высокий RSS на процесс + N×MCP-процессов
  > + несколько отдельных TUI-процессов.
  >
  > Это критический путь — память/конкурентность сейчас важнее косметики.
  >
  > ## Что делает
  > - Жёсткий memory budget на сессию/инстанс (потолок RSS, отдача weak с превышением — как budget on_exceed).
  > - Продвигать одну серверную инстанцию + много сессий (`nocowboy serve`/`attach`/`web`),
  >   а не N отдельных TUI-процессов на проект.
  > - MCP минимизирован до 1–2 (см. `mcp-minimize.md`); shared MCP уже есть — держать один набор.
  > - Индексация/фоновые worker'ы не блокируют event loop и уступают память в idle.
  > - Метрика: N одновременных сессий при пиковом RSS < порога; замер в `perf-gate.md`.
  >
  > ## Точки кода
  > - `packages/opencode/src/server/` — серверная инстанция (много сессий).
  > - `packages/opencode/src/nocowboy/session-metrics.ts`, `budget.ts` — замер/потолки.
  > - `packages/opencode/src/indexing-worker.ts` — фоновый worker (память/блокировка).
  > - `packages/opencode/src/nocowboy/mcp/proxy-standalone.mjs` — shared MCP.
  >
  > ## AC
  > - N сессий (цель: 5–10) работают одновременно на целевом лэптопе без фриза.
  > - Пик суммарного RSS укладывается в бюджет (порог задаётся baseline в perf-gate).
  > - Вторая сессия не поднимает второй набор MCP (shared), не удваивает память пустыми процессами.
  >
  > Source: docs/backlog/working/1.9.0/multi-instance-low-rss.md
  > Audit #2 FAILED — re-opened for a fix: FAIL settings-config-ux, multi-instance-low-rss
  >     ✅ file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx
  >     ✅ file packages/opencode/src/cli/cmd/tui/renderer.ts
  >     ✅ test packages/opencode/test/cli/tui/headless-render.test.tsx
  >     ✅ file docs/features/tui-assembly.md
  >   📌 A
  >
  > Verify directive updated 2026-11-06: daemon/daemon.ts was intentionally removed in 30c48ca048 (ADR-009: one embedded worker per process); the RSS ceiling this feature promises is now proven by memory-budget.test.ts against nocowboy/budget.ts.
  `verify:file docs/features/multi-instance-low-rss.md`
  `verify:file packages/opencode/src/nocowboy/budget.ts`
  `verify:test packages/opencode/test/nocowboy/multi-instance-rss.test.ts`

---

## v1.10.0 — Product-quality TUI pass — model/agent configuration hierarchy with real selectors, readable permissions, complete RU/EN localization, and independent resumable indexing memory budget

- 🔵 Settings — model/agent hierarchy, real selectors, responsive permissions
  > Settings теперь объясняет наследование моделей и не заставляет вводить provider/model вручную.
  >
  > ## Что делает
  > - Иерархия: Providers → Default models (model, small_model) → Agents (default_agent, agent.<name>.model).
  > - Agent row показывает `inherits: <model>`, если явного override нет; смена глобального default не переписывает явные agent-модели.
  > - DialogSettingsModel: только модели настроенных провайдеров, поиск, provider/context/price, `inherit/automatic`, запись через config.update.
  > - DialogSettingsAgent: primary-агенты с описанием роли и automatic.
  > - Permissions: двухколоночный responsive layout, ellipsis вместо mid-word wrap, selector allow/ask/deny/default, keyboard ↑/↓/Enter/Esc.
  > - Сохранение permission-правил сохраняет per-pattern rules и scalar shorthand.
  > Audit #2 FAILED — re-opened for a fix: FAIL settings-config-ux, multi-instance-low-rss
  >     ✅ file packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx
  >     ✅ file packages/opencode/src/cli/cmd/tui/renderer.ts
  >     ✅ test packages/opencode/test/cli/tui/headless-render.test.tsx
  >     ✅ file docs/features/tui-assembly.md
  >   📌 A
  >
  > Verify directive updated 2026-11-06: tui-comprehensive.test.ts was deleted in 30c48ca048 (v1.18.1 TUI refactor); the settings editor contract now lives in tui-structure.test.ts (B4).
  `verify:file docs/features/settings-config-editor.md`
  `verify:test packages/opencode/test/nocowboy/settings-config-model.test.ts`
  `verify:test packages/opencode/test/cli/tui/tui-structure.test.ts`

---
