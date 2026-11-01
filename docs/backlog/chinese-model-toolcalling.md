# Надёжность tool-calling на китайских моделях (DeepSeek/Kimi/Qwen/GLM)

Нормализация tool-calling под китайские модели + self-correct + eval-сюита.

Проблема: движок унаследован от OpenCode-линии, тюнированной под Claude/GPT-класс.
Model-specific адаптации в коде почти нет (единственное — `isLing` в `model-match.ts`).

Зависит от: dev-mode (измерение исходов — вход этой фичи).

## Что делает
- Слой нормализации в `provider/transform.ts` на семью:
  - DeepSeek — `reasoning_content` отдельно от ответа, флаги под v4.
  - Kimi/Moonshot — fallback-парсер tool-call из `content` (JSON/XML) → строгий `tool_calls`.
  - Qwen/GLM — system-prompt паттерны + thinking-флаги.
- Self-correct петля: `malformed tool-call` становится retryable-причиной в `session/retry.ts` — repro-промпт «верни вызов инструмента в корректном формате» вместо падения.
- Eval-сюита: offline unit-тесты (mock-ответы каждой семьи → нормализатор) + живой dogfood-прогон (read→write→bash→multitool).

## Точки кода
- `packages/opencode/src/provider/transform.ts` — слой трансформации (уже использует `ncowboyProviderOptions`, `isLing`).
- `packages/opencode/src/session/retry.ts` — retry-петля с backoff.
- `packages/opencode/src/session/llm.ts` — токен стрима.

## AC
- Доля корректно распознанных tool-call на китайских моделях > 99% на живой сюите.
- Malformed → retry → успех или явный лог причины (без молчаливого падения).
- Offline-тесты детерминированы (не зависят от сети/ключа); живые — отдельный dogfood-флаг.