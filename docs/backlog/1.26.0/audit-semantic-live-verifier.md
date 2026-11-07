# Audit semantic live verifier

> Релиз v1.26.0. Цель: adversarial-проверка запускается сама, другой агент и другая модель.

## Контекст

`audit verify` требует `--attestations <file>` (`cli/cmd/audit.ts:571-575`); вердикты приходят извне.
Контракт verifier уже сильный: другой агент+модель, read-only, evidence + repro, откат при изменении дерева.
Не хватает живого запуска.

## Что делает

- Verifier запускает отдельного агента (по умолчанию `reviewer` + другая модель) с read-only правами.
- Прогоняет repro/tests; confirmed требует evidence + успешный repro (или manual attestation с witness/timestamp).
- Rejected отделяется; precision считается.
- Attestation-файл остаётся входом для ручных/офлайн-проверок.

## Точки кода

- `packages/opencode/src/nocowboy/audit/verify/verifier.ts`, `repro.ts`
- `packages/opencode/src/cli/cmd/audit.ts`
- конфиг `audit.verify` (agent/model/permissions)

## AC

- `audit verify` работает без `--attestations` и подтверждает/отклоняет hypothesis-находки.
- Без evidence/repro — не confirmed; таймаут/изменение дерева — не proof.
- Rejected не в основном отчёте; precision считается.
- Модель/агент verifier отличаются от detector; тест на это.

**Priority:** P1

**Version при импорте:** v1.26.0
