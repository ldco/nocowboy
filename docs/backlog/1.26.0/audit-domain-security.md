# Audit domain security

> Релиз v1.26.0. Первый доменный пак поверх живого semantic-слоя.

## Контекст

Сейчас security — это отдельные правила (secrets, unsafe html, eval, Python sinks). Нет систематического
security-ревью: authz, injection, SSRF, crypto, path traversal, deserialization, headers.

## Что делает

- Детерминированные правила: secrets, injection sinks, path traversal, unsafe deserialization, слабая криптография, отсутствие authz-проверок на границах.
- Semantic security-reviewer с контекстом: ищет логические security-дефекты, не покрытые правилами.
- Все находки — hypothesis до verifier; blocking только при FP=0 на clean corpus.
- Отчёт: security-секция с severity и evidence.

## Точки кода

- `packages/opencode/src/nocowboy/audit/rules/unsafe.ts`, `contract/*`
- `packages/opencode/src/nocowboy/audit/semantic/*`
- корпус `test/nocowboy/audit/precision/`

## AC

- OWASP-классы покрыты defect-кейсами; clean-корпус не даёт FP.
- Blocking только для правил с FP=0; остальные — hypothesis.
- Отчёт содержит security-секцию.
- Тест на каждый класс.

**Priority:** P1

**Version при импорте:** v1.26.0
