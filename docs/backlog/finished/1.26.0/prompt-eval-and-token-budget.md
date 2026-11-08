# Prompt eval and token budget

> Релиз v1.26.0. Промпты влияют на качество кода и на токены; без eval это мнение, а не инженерия.

## Контекст

В репозитории 16 model-specific промптов (`packages/opencode/src/session/prompt/*.txt`, 121 KB суммарно, включая
`nocowboy-ru.txt`), плюс правила `.nocowboy/rules/*`, `AGENTS.md`, tool prompts, MCP tool descriptions, skills.
Есть бюджеты (`budget.ts`: `max_cost_usd`/`max_tokens`), compaction/pruning, лимиты tool output и учёт токенов
(`session/llm.ts`). Но **нет eval-корпуса** (тесты промптов — контрактные/snapshot, не качество) и **нет явного
prompt caching** (`cache_control` в коде не найден; работает только автоматический кэш провайдера, если есть).

## Что делает

- Инвентаризация промптов и карта композиции: system + rules + AGENTS + tool schemas + MCP descriptions + skills +
  memory + retrieved context + conversation + tool outputs. Замер доли каждого в токенах.
- Eval-корпус: задачи × модели × метрики (успех/тест, input/output токены, стоимость, wall time, ретраи,
  вмешательства человека, качество результата).
- Baseline текущих промптов; поиск token sinks; оптимизация: prompt caching (стабильный префикс), дедуп правил,
  progressive disclosure (длинные reference — в skills), model-specific варианты, дисциплина вывода,
  tool-output budgets, compaction.
- Гейт: изменение промпта не ухудшает успех и не увеличивает токены на успешную задачу сверх порога; результаты
  сохраняются.

## Точки кода

- `packages/opencode/src/session/prompt/*.txt`, `session/system.ts`
- `.nocowboy/rules/*`, `AGENTS.md`, `packages/opencode/src/tool/*/prompt.ts`
- `packages/opencode/src/session/llm.ts`, `compaction.ts`, `packages/opencode/src/nocowboy/budget.ts`
- новый `scripts/prompt-eval/*`, corpus/fixtures

## AC

- Есть baseline: успех + токены/стоимость на успешную задачу для текущих промптов.
- Явный prompt caching реализован/проверен (stable prefix); замер экономии.
- Eval запускается одной командой; результаты сохраняются.
- Изменение промпта проходит регресс-гейт (успех не хуже, токены не хуже порога).
- Есть измеримое улучшение (качество или токены) без деградации второго.

**Priority:** P1

**Version при импорте:** v1.26.0
