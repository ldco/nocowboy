# Карта вычистки кодовой базы — NoCowboy (самостоятельный харнесс)

> Дата: 2026-11-01 · Состояние на дату: v1.8.1 · **dated snapshot**, сверено 2026-11-02 (v1.8.8)
>
> Объёмы слоёв измерены на v1.8.1. Файлы с тех пор менялись — перед действиями
> перемеряй, не цитируй числа как текущие.
> Решение зафиксировать в ADR: **Б — больше не клон**. Форк = импортированный снимок без
> байт-соответствия и без upstream-истории (992 коммита, все с 2026-06). Cherry-pick из
> Kilo/OpenCode фактически невозможен; backport'ы идут ручным ledger'ом (13 штук).
> Следствие: inline-изменения в upstream-файлах — наш собственный код, не «долг».

## Слои (измерено)

| Слой | Объём |
|---|---|
| OpenCode upstream (`src/` минус nocowboy) | ~450 файлов, ~93k строк |
| Kilo Code | `kilocode_change` = 3 файла (`tool/task.ts`, `tool/task_status.ts`, `nocowboy/indexing-worker.ts`) |
| NoCowboy core (`src/nocowboy/`) | 330 файлов, 40k строк |
| NoCowboy packages (gateway/indexing/telemetry/runtime/engine-adapter/http-recorder/nutausik/wol) | ~19k строк |

## Инвентаризация `nocowboy_change` (70 файлов, 189 внедрений)

**Внутри `src/nocowboy/` (20 файлов, 30 маркеров)** — не долг, маркеры остались от переноса. Убрать только сами маркеры.

**Внешние (upstream) — 40 файлов, ~160 маркеров.** По решению Б — это наш код, классифицируем:

| Группа | Файлы (маркеры) | Вердикт |
|---|---|---|
| **config** (64) | `config/config.ts` (34), `config/variable.ts` (17), `config/agent.ts` (8), `config/command.ts` (3), `config/markdown.ts` (2) | наш конфиг — оставить, но вынести в `config/nocowboy/` подмножество где возможно |
| **session** (46) | `session/prompt.ts` (22), `session/processor.ts` (9), `session/instruction.ts` (4), `session/llm.ts` (3), `session/revert.ts` (5), `session/status.ts` (1) | сердце цикла — оставить, точечные извлечения где выгодно |
| **tool** (21) | `tool/task.ts` (10), `tool/task_status.ts` (7), `tool/registry.ts` (3) | оставить, влить kilo-остатки |
| **cli/tui** (25) | `cli/cmd/tui/config/tui.ts` (7), `index.ts` (6), `cli/cmd/{worker,ui,serve,run,web,github,plugin/runtime}` (по 1–2) | **цель фазы 3 — собрать в `src/nocowboy/cli/cmd/tui/`** |
| **прочее** (28) | `snapshot/index.ts` (7), `skill/index.ts` (6), `background/job.ts` (6), `nocowboy-sessions/*` (5), `server/.../global.ts` (3), `storage/db.ts` (2), `effect/runtime-flags.ts` (2) | оставить как свой код, пометить слой |

## Мёртвый код — НЕ «нулевой риск»

`lancedb.ts` и `data-migration*` **живые**: `app-runtime.ts` кладёт `DataMigration.defaultLayer`,
`nocowboy/indexing.ts` зовёт `LanceDBRuntime.ensure()`, `cli/cmd/init.ts` пишет `vectorStore: "lancedb"`,
config принимает `indexing.lancedb.directory`. Их удаление — **отдельная задача** «добить миграцию
lancedb→SQLite» (частично сделана: `turso-database-adoption` Phase 2) со своим reachability/data-migration анализом.
Ссылки на `lancedb`/`lance` (indexing-*, provider-balance, provider/port, config/overlay, cli/cmd/profile,
server/httpapi/public) разбираются там же. В минимальной волне удаляется только код, подтверждённый
reachability-анализом.

## Фазы

### Фаза 0 — защита и заморозка
1. Зафиксировать рабочее дерево — **46 файлов** (17 tracked + 29 untracked, вкл. незавершённый `tui-headless.test.ts`): base SHA + решение владельца по каждому набору (коммит / откат / отдельная ветка).
2. Гейт-инвариант: `bun turbo typecheck` + `bun run --cwd packages/opencode test` + `bun scripts/verify-roadmap.ts` — зелёно ДО начала.

### Фаза 1 — подтверждённо-unreachable код
Удалить только код, подтверждённый reachability-анализом, + 30 маркеров-призраков в `src/nocowboy/`.
`lancedb`/`data-migration` сюда не входят — это отдельная задача (см. выше). Гейт после каждого удаления.

### Фаза 2 — убрать 30 маркеров внутри `src/nocowboy/` и 3 kilo-roots
Маркеры в nocowboy-слое не несут смысла (это уже наш код) — чистим. `kilocode_change` в
`tool/task.ts` / `tool/task_status.ts` — принимаем как свой код (D1 — независимый харнесс). Низкий риск.

### Фаза 3 — собрать TUI (вариант А: platform общая, feature — свой)
Сейчас TUI размазан: upstream `routes/session/*` + `feature-plugins/*` + `nocowboy/cli/cmd/tui/*`
+ `nocowboy/plugins/*`. Целевая структура: feature-слой (routes/session, sidebar, контентные
диалоги, feature-plugins, roadmap) — в `src/nocowboy/cli/cmd/tui/`; platform (render-пламбинг
`@tui/*`: keymap/scroll/dialog-примитивы) остаётся. Импорт только nocowboy → `@tui`, убрать
upstream→nocowboy. Карта модулей до переноса, поэлементно под гейтом. Это цель «свой хороший TUI».

### Фаза 4 — зафиксировать в ADR
`docs/adr/00X-independent-harness.md` раздельно: provenance (declared, не byte-verified) — факт;
ownership-политика (своё / platform-общая / adapted) с правилом «feature-код — в `nocowboy/`»,
синхрон с генератором ownership-манифеста.

## Риски и гарантии

| Риск | Гарантия |
|---|---|
| Сломать агентный цикл (session/tool) | фаза 2/3 идут по одному файлу, гейт после каждого |
| Удалить живой lancedb/data-migration | вынесено за волну в отдельную reachability-задачу |
| Регрессия TUI | тесты не покрывают рендер headless — полагаемся на твой прогон после фазы 3 |
| Несохранённые изменения смешаются | фаза 0 фиксирует рабочее дерево до вычистки |