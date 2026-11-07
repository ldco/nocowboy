# Audit semantic live agent

> Релиз v1.26.0. Цель: семантический пасс запускается сам, без внешнего файла вердиктов.

## Контекст

`audit full --semantic` требует `--semantic-output <file>` (`cli/cmd/audit.ts:327-335`). Production сам модель
не вызывает; `createAttestedSemanticAgent` читает файл. Нужен живой агент, который проходит по подсистемам
и возвращает структурированные claims.

## Что делает

- Production `SemanticAgent` запускает сессию/агента с выбранной моделью, передаёт контекст из `audit-context-engine`.
- Валидирует ответ (`validateSemanticClaim`): claim, evidence, file:line, repro, confidence; невалидное — rejected.
- Ретраи/таймауты/стоимость; конфиг `audit.semantic` (модель, лимиты, бюджет).
- Внешний файл остаётся override для офлайн-прогонов и тестов.

## Точки кода

- `packages/opencode/src/nocowboy/audit/semantic/pipeline.ts`, `runner.ts`, `validator.ts`
- `packages/opencode/src/cli/cmd/audit.ts`
- конфиг `audit.semantic`, сессии агента
- тесты с fake + интеграционный прогон

## AC

- `audit full --semantic` работает без `--semantic-output` и создаёт hypothesis-находки.
- Невалидный/пустой ответ → `unchecked`, не `clean`; агентская ошибка не роняет весь прогон.
- Стоимость/время записаны в отчёт.
- Тест: fake-агент → findings; таймаут → unchecked.

**Priority:** P1

**Version при импорте:** v1.26.0
