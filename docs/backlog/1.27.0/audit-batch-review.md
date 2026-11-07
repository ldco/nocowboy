# Batch integration review (LLM)

> Релиз v1.27.0. Параллельный батч (обычно 4 item'а) может дать семантический конфликт: каждый item прошёл свой review и детерминированный `merge-gate`, но вместе они ломают общий контракт. Нужен **LLM-review объединённого диффа батча** — не всего кода, а зоны взаимодействия.

## Контекст

Текущий пайплайн:

1. 4 worker'а параллельно, каждый в своём worktree.
2. 4 reviewer'а в одном сообщении, но **каждый видит только свой item** и свой worktree.
3. Merge по одному; `merge-gate` (бывш. audit #1) — **0 LLM**: changed files + one-hop, level-A verify, merge integrity.
4. `completion-audit` (бывш. audit #2) — в конце roadmap-прогона, **0 LLM** сейчас.

Дыра: item-review не видит соседние ветки; `merge-gate` проверяет механику и changed files, но не семантику взаимодействия. Примеры поломок, которые проходят:

- item A меняет тип/контракт, item B продолжает использовать старую форму;
- A добавляет route/API, B дублирует его с другим поведением;
- A меняет схему/миграцию, B пишет запрос под старую схему;
- A меняет i18n-ключ, B ссылается на старый;
- A меняет permission/boundary, B открывает обход;
- A и B независимо добавляют конфликтующую логику в общий модуль/хук;
- A удаляет/переименовывает символ, B его импортирует (детерминированный graph может поймать, но не смысл).

Это не ловится ни per-item review, ни 0-LLM merge-gate; `completion-audit` ловит поздно и тоже детерминированно. Нужен **batch-review** — LLM по объединённому диффу батча.

## Что делает

1. **Interaction surface.** Для батча >1 item вычислить, есть ли зона взаимодействия:
   - пересечение changed files;
   - пересечение one-hop graph-соседей;
   - общие контракты: типы, API routes, DB schema/migrations, i18n keys, permissions/auth, config/env, события;
   - `depends_on`/общая подсистема/ownership.
   Если пересечения нет — `batch-review` пропускается с записанной причиной (`no interaction surface`), а не молча.
2. **Combined diff.** Собрать объединённый дифф батча + список item'ов, их AC/verify, findings их reviewer'ов, затронутые контракты.
3. **LLM reviewer.** Один batch-reviewer (другая модель, read-only) + при необходимости специалисты по затронутым доменам (security/api-db/i18n/perms). Проверяет:
   - контракты между item'ами;
   - дубли/конфликты поведения;
   - порядок/гонки при совместном выполнении;
   - несовпадение AC одного item с реализацией другого;
   - удалённые/переименованные символы, которые используют соседи;
   - i18n/config/permission drift.
4. **Evidence.** Каждая находка: `file:line`, цитата, reasoning, repro, `affectedItems[]`; без evidence — не finding. `confirmed` / `hypothesis` / `unchecked`; adversarial verifier может подтверждать.
5. **Consequence.**
   - Блокирующая находка: **следующий батч не стартует**, затронутые item'ы re-open/remediation; при integration-branch — блокируется merge в trunk.
   - Неблокирующая: backlog-тикет.
   - Код не правится; findings → routing по item'ам.
6. **Место в пайплайне.**
   - **Предпочтительно:** integration branch. Смержить ветки батча в временную integration-ветку/worktree, прогнать `merge-gate` + `batch-review`, затем fast-forward trunk. Broken batch не попадает в trunk.
   - **Минимум:** после merge батча в trunk, до следующего батча; при провале — re-open. Проще, но trunk временно может быть сломан.
7. **Budget/cost.**
   - Scope = combined diff + interaction zone + contracts, **не весь код**;
   - 1 batch-reviewer + 0–2 специалиста; бюджет на батч; кэш по hash(combined diff + contracts);
   - параллельно с item-review нельзя (нужен merged state), но можно параллелить специалистов внутри batch-review;
   - при `no interaction surface` — 0 LLM.
8. **Терминология.** Это `batch-review`, отдельно от `item-review` (per item, до merge), `merge-gate` (0 LLM, per merge) и `completion-audit` (0 LLM, весь roadmap). См. `audit-terminology.md`.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — integration stack / hook перед merge
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — finish/queue, audit #1
- `packages/opencode/src/nocowboy/autopilot/autopilot.txt` — batch protocol (шаг 5/7)
- `packages/opencode/src/nocowboy/tool/worktree.ts` — queue/approve
- новый `packages/opencode/src/nocowboy/audit/batch-review.ts` — interaction surface + reviewer
- `packages/opencode/src/nocowboy/audit/context/*` (1.26.0) — реальный код для combined diff
- `packages/opencode/src/nocowboy/audit/requirements/*` (audit-codex-level) — AC/требования батча
- `docs/backlog/1.27.0/audit-terminology.md` — термин `batch-review`

## AC

- [ ] Батч >1 item с interaction surface получает `batch-review`; батч без пересечений пропускается с записанной причиной.
- [ ] Interaction heuristic ловит: общий файл, общий one-hop сосед, общий тип/route/schema/i18n/permission/config, `depends_on`.
- [ ] Batch-reviewer видит combined diff + AC/verify + item findings + contracts; другая модель, read-only; evidence обязателен.
- [ ] Блокирующая находка не пускает следующий батч/merge в trunk; затронутые item'ы re-open; неблокирующая — backlog.
- [ ] Код не правится автоматически; findings маршрутизируются по item'ам.
- [ ] Integration-branch путь: broken batch не попадает в trunk; при fallback «после merge» — следующий батч ждёт.
- [ ] Бюджет/время записаны; кэш по combined diff; `no interaction surface` = 0 LLM.
- [ ] Тесты: type/route/schema/i18n конфликт ловится; disjoint batch skip; blocking finding re-open; budget.
- [ ] Термин `batch-review` отделён от `item-review`/`merge-gate`/`completion-audit`; UI/CLI/доки согласованы.
- [ ] `completion-audit` требует PASS `batch-review` для merged items (или записанный `no interaction surface`); нового LLM-прохода в completion нет.

## Связь

- `audit-terminology.md` — словарь (`batch-review`).
- `audit-codex-level.md` — Codex-level агентный аудит; batch-review — его батч-уровень.
- `audit-context-engine.md` (1.26.0) — реальный код для combined diff.
- `roadmap-isolated-worktrees.md` — параллельные батчи и изоляция.
- `roadmap-batch-dependencies.md` — `depends_on` и формирование батча.

**Priority:** P1

**Version при импорте:** v1.27.0
