# Harness fork lineage cleanup

> Релиз v1.29.0. Решение и зачистка fork-lineage: `KILO_*`/`kilocode_change`/`Kilo-Org` в runtime, no-op telemetry-фасад, upstream issue-URL. Сначала ADR: upstream-sync ещё жив или форк отрезан. Без решения — не удалять вслепую.

## Контекст

Харнесс вырос из форка Kilo и до сих пор носит lineage в runtime-коде:

- **130** вхождений `KILO_*`, `kilocode_change`, `parseKiloErrorCode`, `isNocowboyError` (`packages/opencode/src`, `packages/core/src`);
- `packages/core/src/util/log.ts` использует `KILO_RUN_ID` и `KILO_LOG_INITIALIZED_RUN_ID`;
- fatal-экран (`packages/opencode/src/nocowboy/cli/cmd/tui/component/error-component.tsx`) ведёт issue-URL на `github.com/Kilo-Org/kilocode`;
- `packages/nocowboy-telemetry` — **no-op compatibility-фасад**: 48 call sites / 55 импортёров, каждый метод пустой; единственная причина существования — «чтобы call sites остались»;
- исторически активен upstream-sync: `backport-ledger.json`, `engine-manifest.json`, `docs/reference/kilocode-fork-playbook.md`, `docs/upstream-sync-audit.md`, `docs/reference/upstream-port-list.md`.

Это не «плохой код» сам по себе: часть — провенанс форка. Но в новом фреймворке он не должен протекать в runtime-имена, UI и мёртвые фасады. Нужно решение, а не механическая замена.

## Что делает

1. **ADR `docs/adr/00xx-fork-lineage.md`** — выбрать один режим:
   - **A. Upstream-sync остаётся.** Lineage изолируется: один модуль `packages/core/src/upstream/lineage.ts` (или `provenance.ts`) держит `KILO_*`-константы, run-id, маркеры; runtime импортирует только из него. `engine-manifest.json`/`backport-ledger.json` остаются единственным местом провенанса. `kilocode_change`-комментарии живут только в patch-файлах upstream-sync, не в runtime.
   - **B. Форк отрезан.** `KILO_*`/`kilocode_change`/`parseKilo*`/`isNocowboyError` удаляются; upstream-sync tooling и ledger архивируются; `engine-manifest.json` фиксирует историческую точку как read-only provenance.
2. **Переименование runtime-идентификаторов** под выбранный режим: `NOCOWBOY_RUN_ID`, `NOCOWBOY_LOG_INITIALIZED_RUN_ID`, `parseNocowboyErrorCode`, `isNocowboyError` (имя уже почти верное, но парсит Kilo-коды — переименовать/удалить).
3. **Fatal-экран** — убрать `Kilo-Org` URL и stack-in-URL (совместно с H-ERR-01): локальный diagnostic + корректная issue-форма NoCowboy.
4. **Telemetry-фасад** — удалить `packages/nocowboy-telemetry` и все 48 call sites; либо, если нужен локальный счётчик, заменить на один реальный local-only модуль (NUTAUSIK/аналитика) с явным owner. «No-op, чтобы call sites остались» запрещён.
5. **Гейт:** `rg` по `KILO_`, `kilocode_change`, `Kilo-Org` в runtime (кроме `packages/core/src/upstream/lineage.ts` при режиме A и docs/provenance) = 0; no-op telemetry отсутствует; ADR цитируется в `engine-manifest.json`.
6. **Не ломать sync молча.** При режиме A обновить `backport-ledger.json`/скрипты sync под новый модуль; при режиме B — задокументировать, что backport больше не поддерживается.

## Точки кода

- `packages/core/src/util/log.ts` — `KILO_RUN_ID`, `KILO_LOG_INITIALIZED_RUN_ID`
- `packages/opencode/src/nocowboy/errors.ts` — `KILO_ERROR_CODES`, `parseKiloErrorCode`, `isNocowboyError`
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/error-component.tsx` — issue URL
- `packages/nocowboy-telemetry/src/*` — no-op фасад
- `backport-ledger.json`, `engine-manifest.json` — provenance
- `docs/reference/kilocode-fork-playbook.md`, `docs/upstream-sync-audit.md`, `docs/reference/upstream-port-list.md` — sync-контракт
- `docs/adr/00xx-fork-lineage.md` — новый ADR

## AC

- [ ] ADR существует и выбирает A или B с явной причиной и последствиями для upstream-sync.
- [ ] При режиме A весь `KILO_*`/lineage собран в одном модуле; runtime не содержит `KILO_`-имён. При режиме B — удалён полностью.
- [ ] Fatal-экран не ссылается на `Kilo-Org`, не кладёт stack в URL; есть локальный diagnostic.
- [ ] `packages/nocowboy-telemetry` удалён вместе с 48 call sites, либо заменён одним реальным local-only модулем; пустых фасадов нет.
- [ ] Гейт: `rg` по `KILO_|kilocode_change|Kilo-Org` в runtime = 0 (кроме разрешённого provenance-модуля/доков); тест/скрипт.
- [ ] `engine-manifest.json`/`backport-ledger.json` отражают выбранный режим; sync-доки обновлены.
- [ ] `bun run typecheck`, профильные тесты — зелёные.

**Priority:** P1 (ADR первым шагом)

**Version при импорте:** v1.29.0
