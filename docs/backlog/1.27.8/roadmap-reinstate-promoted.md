# Возврат незаконно промоутнутых строк — командой с proof

> Релиз v1.27.8 (P0). Восстановление 39 строк 14 ноября сделано ручной правкой JSON; канон требует команду.

## Контекст

`32f5801f` вернул строки ручным редактированием `docs/roadmap.json` и `docs/roadmap-finished.json`. ADR-023 D5 требует: repair — команда, dry-run по умолчанию, с печатью trunk-proof. Команды не было.

## Что делает

1. Новый `roadmap/reinstate.ts`: чистая `planReinstate({ active, finished, inHead })` → `{ restore, skipped }`; кандидат — `done` с `review.audit.ok === true` и `merged_sha`, который в `HEAD`.
2. Перенос сохраняет `review` verbatim, вырезает строку из архива, мёржит `versions` как `mergeRoadmaps`.
3. CLI `nocowboy roadmap reinstate-promoted [--apply] [--since <iso>] [--until <iso>]`: dry-run печатает `git merge-base --is-ancestor <sha> HEAD` proof; `--apply` пишет. Идемпотентно: уже в активном — no-op.
4. Окно аудита обязательно, когда кандидатов больше, чем промоутнула волна: критерий — `review.audit.at` внутри `[since, until]`. Без окна каждая audited `done`-строка — кандидат (PM4: 73 вместо 39), включая законные промоуты drained-прогонов.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/reinstate.ts`
- `packages/opencode/src/cli/cmd/roadmap.ts` (регистрация команды)
- `packages/opencode/test/nocowboy/roadmap/reinstate.test.ts`

## AC

- [ ] Dry-run перечисляет кандидатов и proof, файлы не изменяет.
- [ ] `--apply` переносит в `merged`, сохраняет `review` побайтно, удаляет из `docs/roadmap-finished.json`.
- [ ] Повторный `--apply` — `restore: []`, файлы не меняются.
- [ ] `done` без `merged_sha` или с sha вне HEAD не тронут и назван в warnings.
- [ ] Окно `--since/--until` фильтрует по `review.audit.at`; строка без метки времени в окно не попадает.
- [ ] PM4: `--since 2026-11-14T15:00:00Z --until 2026-11-14T16:00:00Z` возвращает ровно 39 строк; без окна — 73 (шире инцидента), поэтому окно обязательно в AC.
- [ ] PM4: 39 строк вернулись в `Awaiting completion audit`, повторный прогон — no-op.

**Priority:** P0

**Version при импорте:** v1.27.8

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/roadmap/reinstate.test.ts
bun run --cwd packages/opencode test test/nocowboy/archive.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

ADR-029 раздел 2 (D). Зависит от `promotion-gate-defense-in-depth`.
