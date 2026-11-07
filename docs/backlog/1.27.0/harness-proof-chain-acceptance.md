# Harness proof chain acceptance

> Релиз v1.27.0. К концу 1.27.0 ни один merged item не должен существовать без review, verify и feature-отчёта.

## Контекст

1.26.0 добавляет три механизма: review-verdict gate, verify-before-merge и
`docs/features/<id>.md` с evidence. Но механизм без приёмки легко деградирует:
один legacy-путь, один `--skip-verify`, один reconcile — и proof chain снова дырявый.

`audit-release-acceptance` (1.27.0) принимает **audit-домены**. Этот тикет принимает
**harness proof chain** — отдельный слой.

## Что делает

- Вводит release-гейт для 1.27.0 (и ретроспективно для 1.25/1.26):
  для каждого item'а в `docs/roadmap-finished.json` с реальным merge (`review.merged_sha`)
  обязательны:
  - `docs/attestations/reviews/<id>.json`: APPROVED, reviewer != author,
    `reviewed_head` — предок merged_sha;
  - `docs/attestations/verifies/<id>.json`: passed, `tree` совпадает с деревом merge;
  - `docs/attestations/merge-audits/<id>.json`: checks все true;
  - `docs/features/<id>.md`: evidence-отчёт, не заглушка.
- Любое нарушение — release FAIL с `FAIL <id>` и причиной. Waiver только human,
  с owner/reason/expires; просроченный waiver снова флагается.
- Выборочная ручная проверка 10 item'ов: открыть feature-отчёт и убедиться, что
  evidence соответствует коду/тестам. Результат — в `docs/audit/<date>-audit.md`.
- Проверяет, что legacy/reconcile-пути не создают `merged` без proof: фикстуры
  на metadata-only, crash-recovery, legacy `done`.
- Отчёт: сколько items проверено, сколько с proof, сколько waived, какие зоны unchecked.
- Гейт переиспользует `audit #2`/`markFeatureDone`; не добавляет второй state machine.

## Точки кода

- `packages/opencode/src/nocowboy/roadmap/audit.ts` — proof-проверка merged
- `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts`,
  `review-artifact.ts`, `verify-artifact.ts`
- `scripts/verify-roadmap.ts` — release-режим или отдельный proof-check
- `docs/audit/<date>-audit.md`, `docs/releases/<version>-audit.md`
- тесты: `test/nocowboy/proof-chain.test.ts`, `test/nocowboy/roadmap-audit*.test.ts`

## AC

- Гейт проверяет все четыре артефакта для каждого реального merge; ноль нарушений
  на текущем роадмапе.
- Metadata-only/crash/legacy фикстуры не проходят без proof.
- Waiver с owner/reason/expires; просрочка флагается; waiver виден в отчёте.
- Выборочная проверка 10 items выполнена; результат и unchecked-зоны в отчёте.
- Release FAIL называет item и отсутствующий артефакт, не общую фразу.
- Тесты на успех/каждый вид нарушения/waiver.
- Typecheck/тесты зелёные.

**Priority:** P1

**Version при импорте:** v1.27.0
