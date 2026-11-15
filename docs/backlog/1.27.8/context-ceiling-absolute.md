# Абсолютный потолок контекста вместо процента окна

> Релиз v1.27.8 (P2). run PM4 дошёл до 520k контекста без компакции: порог 80% от 1M-окна = ~838k.

## Контекст

`NoCowboySessionOverflow.limit()` = `min(usable, context * percent)`, `standard = 0.8`. Для `deepseek-flash` (`context = 1048576`) порог ~838k: 625 вызовов, `cache.read` 218M, средний контекст ~349k. В конфиге нет ни `threshold_percent`, ни `context_profile`, ни `budget`.

## Что делает

1. `config.ts`: `compaction.max_context_tokens` (NonNegativeInt, default `160000`; `0` — без потолка).
2. `context-profile.ts`: `ResolvedContextProfile.capTokens` — `standard`/`compact` берут `compaction.max_context_tokens`, `deep` берёт `budget.max_tokens` (deep уже обязан иметь бюджет).
3. `overflow.ts` `limit()`: `min(usable, context * percent, capTokens)`.

## Точки кода

- `packages/opencode/src/nocowboy/session/context-profile.ts`
- `packages/opencode/src/nocowboy/session/overflow.ts`
- `packages/opencode/src/config/config.ts` (`compaction`)
- `packages/opencode/test/nocowboy/context-profile.test.ts`

## AC

- [ ] 1M-окно без конфига → 160000.
- [ ] 128k-окно → 102400 (поведение не изменилось).
- [ ] `max_context_tokens: 0` → только процент.
- [ ] `deep` использует `budget.max_tokens`; без бюджета понижается до `standard`.
- [ ] `session/overflow`, `context-profile` тесты зелёные; `overflow.ts` не вырос.

**Priority:** P2

**Version при импорте:** v1.27.8

## Проверка

```bash
bun run --cwd packages/opencode test test/nocowboy/context-profile.test.ts
bun run --cwd packages/opencode test test/nocowboy/session/overflow.test.ts
bun run --cwd packages/opencode typecheck
```

## Связь

ADR-029 раздел 1. Независим от остальных четырёх.
