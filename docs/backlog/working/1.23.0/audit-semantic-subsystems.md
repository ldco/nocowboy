# Семантический LLM-аудит по подсистемам на срезах графа

## Контекст

Traycer и подобные инструменты запускают LLM-агентов, которые заново читают
репозиторий: отсюда «иногда хорошо, иногда нет» и большой расход токенов. Наш
подход другой: детерминированное ядро уже знает структуру, LLM получает только
срез графа и ищет только то, что правилами не ловится — логику, гонки,
неверные условия, нарушенные инварианты.

## Что делает

- Сборка входа агента: срез `knowledge-graph` (symbols/calls/imports) плюс
  детерминированные находки его зоны; файлы целиком не отправляются.
- Срез и промпт language-aware: язык, идиомы и типовые дефекты берутся из
  language pack; для `unknown` semantic-прогон не стартует и фиксируется в
  покрытии.
- Промпт-контракт: только semantic-классы дефектов, стиль и форматирование
  запрещены.
- Выход строго по схеме находки: `claim`, `evidence`, `repro`, `confidence`.
- Валидатор отбрасывает находки без evidence и `file:line`.
- Coverage ledger: какие подсистемы проверены, какие нет.
- Прогон по одной подсистеме даёт находки либо явный результат «чисто».

## Точки кода

- `packages/opencode/src/nocowboy/knowledge-graph/provider.ts` — срезы графа.
- `packages/opencode/src/nocowboy/knowledge-graph/ast.ts` — символы и вызовы.
- `packages/opencode/src/nocowboy/review/local-review.txt` — образец
  review-промпта.
- `packages/opencode/src/nocowboy/audit/semantic/prompt.ts` — промпт-контракт.
- `packages/opencode/src/nocowboy/audit/semantic/runner.ts` — сборка среза и
  запуск.
- `packages/opencode/src/nocowboy/audit/semantic/ledger.ts` — coverage ledger.
- `packages/opencode/src/nocowboy/audit/languages/` — language packs с
  идиомами и типовыми дефектами.
- `packages/opencode/test/nocowboy/audit/semantic/` — тесты.

## AC

- Вход агента — срез графа плюс детерминированные находки зоны; тест сборки
  промпта не включает файлы целиком (critical).
- Валидатор отбрасывает находку без evidence, `file:line` или repro (тест).
- Coverage ledger перечисляет проверенные и непроверенные подсистемы.
- Промпт содержит `language` и идиомы из пака; тест фиксирует ключевые секции.
- Прогон на одной подсистеме даёт находки в схеме либо явный результат «чисто».
- Для `unknown` языка semantic-прогон помечается непроверенным, а не выдаёт
  «чисто» (тест).
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P1
**Version при импорте:** v1.23.0
