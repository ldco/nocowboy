# Adversarial-верификация находок

## Контекст

LLM-аудит без проверки врёт: часть находок — галлюцинации, часть — стиль,
часть — неверная интерпретация кода. SENAR Rule 5 требует независимой проверки
результата, а не доверия первому ответу. Верификация должна быть узкой:
проверить одну находку дешевле, чем заново читать репозиторий.

## Что делает

- Каждая semantic-находка проходит независимого верификатора: другая модель,
  read-only, с правом запускать repro-команду.
- Вердикт `confirmed`/`rejected` с evidence; rejected не попадает в основной
  отчёт, а идёт в отдельный раздел с причиной.
- Метрика precision = `confirmed / (confirmed + rejected)` по прогону.
- Таймаут на repro и запрет на запись в дерево.
- Ручной spot-check как attestation, если repro не автоматизируется.

## Точки кода

- `packages/opencode/src/nocowboy/review/review.ts` — базовая модель ревью.
- `packages/opencode/src/nocowboy/review/cascade.ts` — выбор модели.
- `packages/opencode/src/nocowboy/agent-manager/` — запуск отдельного агента.
- `packages/opencode/src/nocowboy/audit/verify/verifier.ts` — контракт
  верификатора.
- `packages/opencode/src/nocowboy/audit/verify/repro.ts` — запуск repro.
- `packages/opencode/test/nocowboy/audit/verify/` — тесты.

## AC

- Верификатор — отдельный агент/модель, read-only, с правом запускать repro;
  конфигурация покрыта тестом (critical).
- Поддельная находка отклоняется (тест с фикстурой).
- Реальная находка подтверждается только с evidence.
- Rejected не попадает в основной отчёт и имеет причину.
- Precision считается и печатается.
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P1
**Version при импорте:** v1.23.0
