# Baseline budget: владелец, причина и обязательное сокращение

## Контекст
Baseline уже 1667 + 1799 записей. Ratchet умеет «не расти», но ничто не заставляет сокращать. Через 2–3 релиза это музей легаси: «новых нет» будет означать «мы перестали смотреть».

## Что делает
- У каждой baseline-записи есть owner, reason и expires (файл `scripts/audit-baseline-notes.json` или поля записи); запись без причины не принимается.
- `audit full` печатает shrink report: fixed id, топ правил, возраст записей.
- `audit baseline --update` требует `--reason`; рост без причины — exit 1.
- Бюджет на детектор и релизный target (например, −10% записей за релиз); release-check падает при превышении.
- План сокращения: какие правила/пакеты дают больше всего записей и что делаем (фикс, allowlist с причиной, удаление правила).

## Точки кода
- `packages/opencode/src/nocowboy/audit/baseline.ts`, `ratchet.ts`
- `scripts/audit-*-baseline.json`, `scripts/graph-audit.ts`, `scripts/quality-ratchet.ts`
- `docs/features/audit-baseline-budget.md`

## AC
- Baseline-запись без owner/reason отклоняется.
- `--update --reason` принимает рост; `--update` без причины — exit 1.
- Shrink report перечисляет fixed id и топ правил.
- Релизный бюджет проверяется и падает при превышении.
- Тест на temp-baseline.

**Priority:** P0
**Version при импорте:** v1.24.0

## Зависимости
`audit-baseline-trunk-authority`.
