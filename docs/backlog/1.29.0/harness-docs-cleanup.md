# Harness docs cleanup

> Релиз v1.29.0. **Только после H-DOC-01.** Lifecycle-система размечает дерево; этот тикет делает его маленьким и честным. 559 markdown-файлов — это музей, а не документация. Архив проекта — git history, а не папка.

## Контекст

Сейчас `docs/` — **559 markdown-файлов**:

| Дерево | Файлов | Что это сейчас |
|---|---:|---|
| `docs/features/**` | **318** | смесь живых контрактов и исторических записей по фичам |
| `docs/backlog/**` | 107 | human inbox (агент создаёт, но не импортирует и не удаляет) |
| `docs/releases/**` | 50 | релизные досье; patch/minor дублируют `CHANGELOG.md` |
| `docs/archive/**` | 23 | историческое дерево |
| `docs/reference/**` | 13 | справочники (часть живая, часть историческая) |
| `docs/analysis/**` | 11 | анализы/разборы |
| `docs/adr/**` | 11 | решения (часть читает `PRINCIPLES.md`) |
| `docs/attestations/**` | 6 | review-evidence |
| `docs/guides/**` | 5 | живые гайды |
| `docs/plans/**` | 3 | планы (исторические) |
| `docs/codex_audit/**` | 3 | audit-evidence |
| `docs/legal/**` | 1 | 152-ФЗ (живой) |
| root `docs/*.md` | 8 | README, PRINCIPLES, TAB_ARCHITECTURE, known-issues и др. |

Генерируются только `docs/ROADMAP.md` и `docs/CHANGELOG.md`. Всё остальное — ручное.

## Ответ на «555 — это нормально?»

Нет. В нормальном проекте столько доков не бывает; столько бывает в ОС с man-pages. Целевой бюджет харнесса:

| Метрика | Сейчас | Цель | Гейт |
|---|---:|---:|---:|
| Canonical (live) | ~60+ | **≤ 30** | fail при > 30 |
| Всего tracked `.md` (без generated) | 559 | **≤ 120** | fail при > 120 |
| `docs/features/**` | 318 | **≤ 12** контрактов + индекс | fail при > 12 |
| `docs/releases/**` | 50 | **≤ 5** major-notes + CHANGELOG | fail при > 5 |
| `docs/analysis/**` | 11 | **≤ 3** | fail при > 3 |
| `docs/attestations/**` | 6 | **≤ 3** | fail при > 3 |
| `docs/plans/**` | 3 | **0** (архив) | fail при > 0 |
| `docs/codex_audit/**` | 3 | **0-1** | fail при > 1 |
| `docs/backlog/**` | 107 | ≤ 30 открытых | предупреждение (решает человек) |

Числа — предмет решения человека; гейт должен быть числом, а не «примерно».

## Ownership map: что читает харнесс автоматически

### Auto-read / do not touch without migration

| Путь | Кто читает |
|---|---|
| `AGENTS.md` | старт каждой сессии |
| `.nocowboy/rules/*` (8) | старт каждой сессии |
| `.nocowboy/agent/*`, `.nocowboy/command/*`, `.nocowboy/skills/*`, `.nocowboy/soul/*` | агенты/команды/скиллы/идентичность |
| `docs/roadmap.json`, `docs/roadmap-finished.json` | roadmap/audit/verify |
| `docs/ROADMAP.md`, `docs/CHANGELOG.md` | generated; roadmap-инструменты |
| `docs/backlog/**` | импорт (только человек) |
| `docs/README.md` | карта (после H-DOC-01 — generated index) |
| `docs/PRINCIPLES.md` | канон принципов; читается `AGENTS.md` |
| `docs/reference/engine-manifest.md` | provenance движка |
| `docs/known-issues.md` | `version:check` |
| `docs/legal/152FZ-COMPLIANCE.md` | compliance-контракт |
| `docs/adr/**` | решения; `PRINCIPLES.md` ссылается на ADR-008 |
| **отдельные файлы** `docs/features/**` | roadmap `verify`, PRINCIPLES, scripts, ссылки из AGENTS |
| `docs/guides/**` | живые операционные гайды |

**Ключевой факт:** `docs/features/**` — смешанная папка. Нельзя чистить «по директории»: часть файлов — живые контракты, на которые ссылаются verify/PRINCIPLES/AGENTS; часть — исторические записи. Нужен **reference graph по файлам**.

### Свободно для консолидации/переписывания

- `docs/reference/**` (кроме `engine-manifest.md`) — часть справочников устарела.
- `docs/analysis/**`, `docs/attestations/**`, `docs/plans/**`, `docs/codex_audit/**`.
- `docs/releases/**` — patch/minor свернуть в `CHANGELOG.md` + архив; major/breaking notes (≤5) остаются canonical.
- Неиспользуемые `docs/features/**` (после reference graph).

### Evidence / record → архив

- Неиспользуемые `docs/features/**` → сводка по релизу + `docs/archive/`.
- `docs/releases/**` → `CHANGELOG.md` (generated) + 5 major-notes; остальное в `docs/archive/`.
- `docs/analysis/**`, `docs/attestations/**`, `docs/plans/**`, `docs/codex_audit/**` → `docs/archive/` (или удалить, если контент уже в roadmap/git).
- `docs/archive/**` — единственный архивный корень; не растёт без `status: archived`.

### Human-only

- `docs/backlog/**` — агент создаёт тикет, но не импортирует и не удаляет человеческие идеи.
- `docs/roadmap.json` — импорт только человек.
- `docs/roadmap-finished.json` — пишет архивный инструмент.

### Generated

- `docs/ROADMAP.md`, `docs/CHANGELOG.md`, `docs/README.md` (после H-DOC-01), `docs/index.json`.

## Что делает

1. **Freeze.** Новые доки — только в целевые папки; новые feature-доки запрещены до конца чистки.
2. **Inventory.** `scripts/docs-inventory.ts` → `docs-inventory.json`/CSV:
   - `path`, `status`, `kind`, `last_modified`, `bytes`;
   - `inbound_links`, `refs_agents`, `refs_rules`, `refs_scripts`, `refs_tests`, `refs_roadmap_verify`, `refs_code`;
   - `classification`: `keep` / `merge` / `archive` / `delete`.
   Правило: `refs_*` non-empty = **do-not-delete**; перенос — только с обновлением читателя в том же коммите.
3. **Triage.** Каждому файлу — класс:
   - **Keep/canonical** — живой контракт/гайд/решение; переписать, добавить `last_verified`.
   - **Merge** — дубль (features ↔ reference ↔ guides ↔ releases); слить в один canonical.
   - **Archive** — историческое evidence, есть provenance, нет live-ссылок → `docs/archive/` + `status: archived` + `replaces`.
   - **Delete** — дубль/one-off/устаревший черновик; контент уже в git/roadmap/changelog.
4. **Archive/delete.** Обновить ссылки; `AGENTS.md`/PRINCIPLES/roadmap verify не должны сломаться.
5. **Rewrite canonical.** Каждый keep-док переписать против кода: `last_verified`, ссылки на файлы/гейты/команды; убрать историю и «v2-final».
6. **Gate.** `docs-budget` + lifecycle: превышение чисел §«Ответ», orphan canonical, duplicate topic, dead link, перенесённый auto-read без читателя.
7. **Update readers.** `AGENTS.md`, `docs/README.md`, `docs/index.json`, skills — в том же коммите, что и перенос.

## Точки кода

- `docs/**` — единственное содержимое, которое чистится
- `scripts/generate-docs.ts` / новый `scripts/docs-inventory.ts`, `scripts/docs-budget.ts`
- `package.json` — `docs:check` + `docs:budget`
- `AGENTS.md`, `.nocowboy/rules/*`, `.nocowboy/skills/*`
- `docs/PRINCIPLES.md`, `docs/reference/engine-manifest.md`, `docs/known-issues.md`, `docs/legal/152FZ-COMPLIANCE.md`
- `packages/opencode/src/nocowboy/roadmap/*` — verify/import (только чтение, не менять)
- `.nocowboy/rules/backlog-human-import-only.md` — граница human-only

## AC

- [ ] `docs-inventory.json` существует; у каждого файла есть `classification` и `refs_*`.
- [ ] `docs/features/**` ≤ 12 контрактов + индекс; остальное — `docs/archive/` или удалено.
- [ ] `docs/releases/**` ≤ 5 major/breaking notes; per-patch файл запрещён; patch/minor — только `CHANGELOG.md`/архив.
- [ ] `docs/analysis/**` ≤ 3, `docs/attestations/**` ≤ 3, `docs/plans/**` = 0, `docs/codex_audit/**` ≤ 1.
- [ ] Canonical ≤ 30; total tracked md ≤ 120 (без generated).
- [ ] Каждый canonical-док переписан против кода: `last_verified` + ссылки на файлы/гейты/команды.
- [ ] Ни один auto-read файл не сломан: `AGENTS.md`, PRINCIPLES, roadmap verify, skills — зелёные.
- [ ] `docs/README.md`/`docs/index.json` перегенерированы; дрифт = fail.
- [ ] Baseline/allowlist для docs-budget отсутствует.
- [ ] Человек утвердил все `delete` для `docs/features/**` и `docs/backlog/**` не трогал.
- [ ] `bun run docs:check`, `bun run typecheck`, профильные тесты — зелёные.

## Порядок

Только после **H-DOC-01** (lifecycle: статусы, `kind`, индекс, гейт). H-DOC-01 размечает дерево; этот тикет его сокращает. Не начинать, пока lifecycle-гейт не в trunk: иначе чистка снова будет «по папкам», а не по ссылкам.

**Priority:** P1

**Version при импорте:** v1.29.0
