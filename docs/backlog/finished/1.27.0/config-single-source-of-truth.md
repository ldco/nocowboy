# Config single source of truth — models global by default

> Релиз v1.27.0. Настройки в TUI должны быть единственным источником правды. Сейчас эффективная модель — это merge из project config, global config, model-state и **hardcoded fallback в `agent/index.ts`**. Это не «дефолт», это скрытый четвёртый слой.

## Контекст

Порядок резолва модели (`packages/opencode/src/nocowboy/agent/index.ts:424-436`):

1. `agent.<name>.model` из конфига;
2. глобальный `model`;
3. **hardcoded fallback** (`deepseek-v4-flash`, `moonshotai/kimi-k3`, `deepseek-v4-pro`).

Куда пишет TUI:

| Поверхность | API | Куда |
|---|---|---|
| Settings → model / small_model / agent / permissions / compaction / budget / tools | `sdk.client.config.update` → `Config.update` → `NoCowboyConfig.updateProjectConfig` | **project config**: ближайший `nocowboy.jsonc|json` / `opencode.jsonc|json` / `config.json` вверх по дереву; если нет — `<project>/.nocowboy/nocowboy.jsonc` |
| Agent model dialog | `sdk.client.config.overlayUpdate({ scope: "global" })` → `Config.updateGlobal` | **global config**: `~/.config/nocowboy/nocowboy.jsonc` |
| Permission «always» | `config.updateGlobal` | **global config**: `~/.config/nocowboy/nocowboy.jsonc` (первый существующий из `nocowboy.jsonc|json`, `opencode.jsonc|json`, `config.json`; если нет — создаёт `nocowboy.jsonc`) |
| Recent/favorite/variant | `KilocodeModelState` | `~/.local/share/nocowboy/model.json` — **UI-состояние, не конфиг** |

Итог: эффективная модель = global config ⊕ project config ⊕ model-state ⊕ hardcoded fallback. TUI не показывает, откуда взялось значение; hardcoded fallback может маскировать отсутствие настройки.

**Пример реального дублирования:** `agent.architect.model = deepseek/deepseek-v4-pro` есть **и** в global (`~/.config/nocowboy/nocowboy.jsonc`), **и** в project (`nocowboy.json`). То же для `planner`, `worker`, `reviewer`, `auto`; `compaction`, `summary`, `title`, `nocowboy` есть только в project; top-level `model`/`small_model` — только в project. Effective: project перекрывает global (значения сейчас совпадают). Architect здесь не особенный — у него, как и у остальных, **две одинаковые записи**; это и есть дублирование.

## Решение: модели — глобальные

Модели — это пользовательская настройка, а не проектная. Пока нет реальной необходимости в per-project моделях, действует правило:

- `model`, `small_model`, `agent.<name>.model` живут **только в global config** (`~/.config/nocowboy/nocowboy.jsonc`); top-level `model`/`small_model` и `compaction`/`summary`/`title`/`nocowboy` переносятся туда же;
- project config их **не пишет** и не дублирует; project override — только явное продвинутое действие, отображается как override;
- Settings → model/small_model должен писать **global**, а не project;
- Agent model dialog уже пишет `scope: "global"` — это правильно, оставить;
- `~/.local/share/nocowboy/model.json` — только recent/favorite/variant, не effective model.

Текущий баг: `dialog-settings-model.tsx` вызывает `config.update` (project), поэтому default/small model уезжают в project config. Agent dialog при этом пишет global — две поверхности, два файла.

## Что делает

1. **Один authority.** Зафиксировать:
   - **global config** (`~/.config/nocowboy/nocowboy.jsonc`) — пользовательские дефолты: global model, agent models, small_model, permissions, budget;
   - **project config** (`<project>/nocowboy.jsonc` или `<project>/.nocowboy/nocowboy.jsonc`) — только проектные overrides; для моделей — **только явный opt-in**, по умолчанию их там нет;
   - precedence: project > global > defaults; model-state — только UI (recent/favorite/variant), не влияет на effective model.
2. **Один write path.** TUI Settings и Agent dialog используют один API с явным `scope: "global" | "project"`; никакого неявного default. UI показывает, в какой файл будет записано.
3. **Убрать hardcoded per-agent модели из `agent/index.ts`.** Дефолты — в одном `defaults`-модуле (или в config schema default), а не в каждом агенте. `resolveModel` возвращает `{providerID, modelID, source}`; Settings показывает effective value + source.
4. **Zero-config.** Если модель не задана нигде — либо один явный default из `defaults`, либо понятная ошибка «no model configured», но не молчаливый fallback на случайную модель.
5. **Model-state.** `~/.local/share/nocowboy/model.json` остаётся UI-only; никогда не участвует в резолве effective model.
6. **Тесты.** TUI write → файл → `resolveModel`; global vs project precedence; отсутствие hardcoded пути; source reporting; `scope` обязателен.

## Точки кода

- `packages/opencode/src/nocowboy/agent/index.ts:424-436` — `resolveModel`, hardcoded fallback
- `packages/opencode/src/config/config.ts` — `update`, `updateGlobal`, `globalConfigFile`, precedence
- `packages/opencode/src/nocowboy/config/config.ts` — `projectConfigUpdateTarget`, `updateProjectConfig`
- `packages/opencode/src/nocowboy/server/httpapi/handlers/config-console.ts` — `overlayUpdate`
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-config-model.ts` — Settings write path
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-agent-model.tsx` — agent dialog
- `packages/opencode/src/nocowboy/config/model-state.ts` — UI state
- `docs/backlog/1.27.0/audit-model-policy.md` — audit-модели должны читать этот authority

## AC

- [ ] Effective model резолвится из project/global config с явным source; hardcoded per-agent моделей нет.
- [ ] TUI Settings (model/small_model) пишет в **global** config; Agent dialog — тоже global; project config не получает model-ключи по умолчанию.
- [ ] Project override моделей — только явное действие, помеченное как override; иначе модели глобальные.
- [ ] TUI Settings и Agent dialog используют один API с обязательным `scope`; UI показывает целевой файл.
- [ ] `resolveModel` возвращает source; Settings показывает «effective: X (source: global/project/default)».
- [ ] Model-state (`~/.local/share/nocowboy/model.json`) не влияет на effective model.
- [ ] Zero-config: один явный default или понятная ошибка; молчаливого fallback на случайную модель нет.
- [ ] Precedence project > global > defaults покрыт тестами; TUI write→read→resolve — тест.
- [ ] Документация: модели — global; project config — только opt-in override; где лежит каждый файл.
- [ ] Project `nocowboy.json` очищен от дублей `model`/`small_model`/`agent.*.model` (после переноса в global); effective значения не меняются.
- [ ] `audit-model-policy.md` ссылается на этот authority; effective audit-модели берутся отсюда.
- [ ] `bun run typecheck`, профильные тесты — зелёные.

**Priority:** P1

**Version при импорте:** v1.27.0
