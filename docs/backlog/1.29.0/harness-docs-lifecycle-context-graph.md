# Harness docs lifecycle & context graph

> Релиз v1.29.0. Нормативный контракт жизненного цикла доков: один frontmatter-статус на файл, выводимый индекс, фильтрация контекста «canonical by default». PM4 DOC-01 реализует этот же контракт у себя; здесь — механизм и dogfood харнесса.

## Контекст

Сейчас `docs/` харнесса — **555 markdown-файлов, из них 0 с `status:`**. Индекс `docs/README.md` написан рукой и врёт при переименовании/замене. `scripts/generate-docs.ts` генерирует только `ROADMAP.md`/`CHANGELOG.md` из `roadmap.json`; жизненного цикла доков нет. Лоадер контекста (`AGENTS.md`, `.nocowboy/rules/*`, skills, NUTAUSIK) не видит per-file сигнала: заброшенный draft в `docs/architecture/` весит для агента ровно столько же, сколько канонический контракт. `docs/archive/` есть как папка, но не как статус; `replaces`/«этот док отменён тем» топологии нет.

Этот тикет — **нормативный контракт** для PM4 `DOC-01`; PM4 не изобретает свои поля.

## Что делает

1. **Контракт.** `docs/reference/docs-lifecycle-contract.md` — единственный normative spec:
   ```yaml
   ---
   title: <Doc Title>
   target: no-cowboy
   status: canonical        # canonical | draft | deprecated | archived
   kind: reference          # architecture | guide | reference | feature | evidence | audit | adr | legacy | inbox
   updated: 2026-11-07      # ISO date
   replaces: []             # пути, которые этот док отменяет
   related: []              # входящие связи
   ---
   ```
   Enum/поля/семантика — закрытые. Второй диалект запрещён.
2. **Индекс выводится.** `scripts/docs-lifecycle.mjs` (generate + `--check`) строит `docs/INDEX.md` и машиночитаемый `docs/index.json` из frontmatter. `docs/README.md` становится generated-файлом с маркером. `docs:check` включает `--check`; дрейф = exit 1.
3. **Loader canonical by default.** Новое правило `.nocowboy/rules/docs-lifecycle.md` + строка в `AGENTS.md` + skill-инструкция: по умолчанию читаются только `status: canonical`; `draft`/`deprecated`/`archived` — только по явному запросу; `replaces`/`related` — топология, а не проза.
4. **Dogfood 555 файлов.** Одноразовая миграция: live-доки (`docs/adr/**`, `docs/guides/**`, `docs/reference/**`, `docs/legal/**`, `docs/PRINCIPLES.md`, `docs/TAB_ARCHITECTURE.md`, `docs/что-такое-ноковбой.md`, `docs/known-issues.md`) — `canonical`; `docs/features/**` — `kind: feature`, `status: archived`; `docs/backlog/**` — `kind: inbox`, `status: draft`; `docs/analysis/**`, `docs/codex_audit/**`, `docs/attestations/**`, `docs/plans/**`, `docs/archive/**`, `docs/upstream-sync-audit.md` — `kind: evidence|audit|plan`, `status: archived`; `docs/releases/**` — `kind: release`: major/breaking → `canonical` (≤5), patch/minor → `archived`; generated `docs/ROADMAP.md`, `docs/CHANGELOG.md`, `docs/README.md` — исключены по маркеру, не по списку.
5. **Гейт.** `docs:check` падает на: missing status в live; `draft|deprecated|archived` в live; `kind` вне enum; `updated` не ISO; `replaces` на missing/неархивный путь; дрейф индекса; `docs/depricated` (файл или ссылка). **Baseline/allowlist не создаётся**: миграция одноразовая.
6. **Parity с PM4.** Контракт — источник для PM4 `DOC-01`; parity-тест фиксирует совпадение enum/полей. PM4 вендорит схему; расхождение = fail.

## Точки кода

- `docs/README.md` — становится generated (`docs/INDEX.md` или тот же файл по решению)
- `scripts/generate-docs.ts` — расширить или рядом `scripts/docs-lifecycle.mjs`
- `package.json` — `docs:check` включает lifecycle `--check`
- `docs/reference/docs-lifecycle-contract.md` — новый normative spec
- `.nocowboy/rules/docs-lifecycle.md` — новое правило загрузки контекста
- `AGENTS.md` — строка «canonical by default»
- `packages/opencode/src/nocowboy/session/*` — контекст сессии/checkpoint читает только canonical
- `packages/nutausik/*` — knowledge/memory-лоадер уважает `status`
- `packages/nocowboy-indexing/*` — markdown-индексер пропускает non-canonical по умолчанию

## AC

- [ ] `docs/reference/docs-lifecycle-contract.md` существует; enum/поля закрыты и совпадают с PM4 `DOC-01`.
- [ ] Все 555 доков классифицированы: live — явный `status: canonical`, evidence/inbox — объявленный default; файлов без классификации нет.
- [ ] `docs/INDEX.md` + `docs/index.json` генерируются из frontmatter; `docs:check --check` ловит дрейф.
- [ ] Загрузчик по умолчанию отдаёт только canonical; `archived`/`draft` — по явному запросу; тест на это.
- [ ] `replaces`/`related` валидируются; устаревшее лежит в `docs/archive/`; `docs/depricated` отсутствует.
- [ ] `docs/releases/**`: major/breaking — `canonical` (≤5), patch/minor — `archived`; per-patch release-файл запрещён.
- [ ] Негативные фикстуры падают: missing status, wrong enum, deprecated в live, replaces→missing, drift индекса.
- [ ] Нет `*-baseline.json`/allowlist для lifecycle-правил; временный codemod удалён.
- [ ] `bun run docs:check`, `bun run typecheck`, профильные тесты — зелёные.

**Priority:** P1

**Version при импорте:** v1.29.0
