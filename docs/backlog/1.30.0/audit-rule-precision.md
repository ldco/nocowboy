# Аудит: 5 ложных срабатываний stack-правил Drizzle/Zod

> Релиз v1.30.0 (P2). Источник: инцидент 2026-11-14 — merge gate в зоне
> `session/`, `storage/` дал 5 блокеров, которые при проверке оказались
> ложными срабатываниями собственных правил.

## Контекст

Принято в baseline (expiry 2026-12-14), но это **не долг кода — это баг
детектора**, поэтому оба обязаны быть исправлены:

| Правило | Место | Почему ложное |
|---|---|---|
| `stack/drizzle/update-without-where` | `session/projectors.ts:33`, `storage/session-usage-backfill.ts:89` | `.where(eq(...))` стоит на следующей строке многострочной цепочки; детектор смотрит только строку `.update()` |
| `stack/drizzle/tx-global-db` | `session/todo.ts:46`, `storage/retention.ts:84`, `storage/session-usage-backfill.ts:56` | колбэк транзакции принимает параметр **с именем `db`**, детектор считает его глобальным |
| `stack/drizzle/select-without-projection` | 15 сайтов | намеренный полный select в внутренних путях (полный `Info`), правило выдаёт warning |

## Что делает

1. `matchRegexInCode`-подобная многострочность для `update(...)->.where(...)`:
   смотреть следующий `.where(` в пределах того же statement.
2. Для `tx-global-db` — определять, что имя внутри callback связано с параметром
   транзакции (scope-анализ, а не имя), прежде чем считать его глобальным.
3. `select-without-projection`: warning остаётся, но не блокирует merge.

## Проверка

Новый corpus-кейс на каждый паттерн (плохой/хороший), strict equality в
`stack-packs` conformance; `audit baseline --workflow --check` без этих 5 id.
