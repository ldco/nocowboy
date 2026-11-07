# Confidence gating: hypothesis никогда не блокирует и не создаёт тикет

## Контекст
Semantic-находки — hypothesis. Если ratchet или `audit promote` начнут их блокировать/тикетить, получим ложную работу и потеряем доверие. Подтверждение — только adversarial verifier с evidence и repro.

## Что делает
- Ratchet блокирует только `confidence=confirmed`; hypothesis идёт в отдельный отчёт.
- Adversarial verifier переводит hypothesis→confirmed только с evidence и repro; без этого — rejected.
- `audit promote` создаёт тикеты только из confirmed.
- `audit full`/report показывает три секции: confirmed, hypothesis, unchecked.
- Тест: hypothesis-находка никогда не даёт exit 1 и не создаёт тикет.

## Точки кода
- `audit/ratchet.ts`, `audit/workflow.ts`, `audit/tickets.ts`, `audit/semantic/*`, `audit/verify/*`
- `packages/opencode/test/nocowboy/audit/workflow/`, `test/nocowboy/audit/semantic/`

## AC
- Hypothesis не блокирует (exit 0).
- Confirmed блокирует и создаёт тикет.
- Rejected не попадает в основной отчёт.
- Promote без confirmed отклоняется.
- Тест на смешанный набор.

**Priority:** P0
**Version при импорте:** v1.24.0

## Зависимости
`audit-false-positive-containment`.
