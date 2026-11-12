# NUTAUSIK memory search — кириллица

> Релиз v1.29.0 (P1). `memory_search` не находит запись, которую сам же сохранил: `toFtsQuery` вырезает кириллицу регуляркой `\w` (ASCII-only), запрос схлопывается в пустую строку и возвращается `No results found.`

## Контекст

Инцидент 2026-11-12 (эта сессия). Записи существуют и читаются по id, но поиск их не видит:

| запрос | результат |
|---|---|
| `memory_get(647)` | запись отдана полностью (`created_at 2026-11-12T17:32:16Z`) |
| `memory_search("NOCOWBOY_VERSION launcher define build identity")` | находит #648 |
| `memory_search("описанный будущий тег ломает гейт")` — точная фраза из title/content #647 | `No results found` |
| `memory_search("лок")`, `memory_search("локи")`, `memory_search("reaper")` | `No results found` |
| `memory_search("лок reaper stale")` | `No results found` |

Причина найдена в коде, это не гипотеза:

- `toFtsQuery` (`packages/nutausik/src/backend/fts.ts:26-34`) чистит запрос как
  `query.replace(/[^\w\s-]/g, ' ')`. В JS `\w` — это `[A-Za-z0-9_]`, без флага `u`
  и без Unicode-свойств, поэтому **любой кириллический символ заменяется пробелом**.
  Запрос «описанный будущий тег ломает гейт» → пустая строка.
- `ftsSearch` (`fts.ts:36-38`) при пустом sanitized делает `return []`,
  `memorySearch` (`packages/nutausik/src/service/knowledge.ts:44-47`) превращает это
  в `'No results found.'`. Пользователь видит «ничего не найдено», а не «запрос
  вычищен целиком».
- Индекс при этом в порядке: FTS5-таблицы созданы без `tokenize=` (`packages/nutausik/src/backend/schema.ts:264-285`),
  то есть дефолтный `unicode61`, который кириллицу токенизирует. Проверено прямым
  MATCH мимо нормализатора по живой БД проекта:

  ```
  SELECT rowid, title FROM fts_memory WHERE fts_memory MATCH '"выпущенный"' LIMIT 5;
  → 647 | version:check: версия пакета = последний выпущенный релиз; …
  ```

  То есть токен в индексе есть, и виноват **только** `toFtsQuery`. Проверка самого
  нормализатора: `toFtsQuery("лок")` → `""`, `toFtsQuery("лок reaper stale")` →
  `"reaper" "stale"` (кириллица потеряна, ASCII сохранён).
- Вторая половина: между токенами неявный **AND** (`fts.ts:14-22`, комментарий про
  `terminal-guard`). Смешанный запрос «лок reaper stale» теряет кириллицу и требует
  `reaper`+`stale` в одной записи — отсюда пусто даже там, где кириллица не нужна.

Практическое следствие: агент, сохранивший урок, не может его найти по смыслу; он
находит его только по ASCII-термину или по id. Именно поэтому durable-артефактом в
этой сессии остался документ в git, а не запись памяти.

## Что делает

1. **Unicode-безопасная нормализация.** `toFtsQuery` чистит по `[^\p{L}\p{N}_\s-]` с
   флагом `u`, сохраняя текущее поведение для ASCII, дефиса и кавычек FTS5.
2. **Контракт поиска зафиксировать.** Решить и записать в комментарии/тикете, что
   означает multi-token запрос: AND (как сейчас) или OR для исследовательского
   поиска. Решение покрыть тестом; поведение не должно зависеть от языка токена.
3. **Пустой sanitized — не «ничего не найдено».** Если после очистки токенов не
   осталось, это отдельное сообщение (`query has no searchable tokens`), а не
   результат поиска: молчаливая пустота маскирует дефект нормализации.
4. **Не менять процесс-границу.** Тот же MCP-инструмент `nutausik_memory_search`, тот
   же сервис `serviceKnowledge.memorySearch`, та же FTS5-схема; никакого второго
   индекса и никакой внешней модели.

## Точки кода

- `packages/nutausik/src/backend/fts.ts` — `toFtsQuery`, `ftsSearch`
- `packages/nutausik/src/service/knowledge.ts` — `memorySearch`
- `packages/nutausik/src/backend/schema.ts` — `FTS_SQL` (токенизатор; менять только если тест докажет, что индекс не содержит кириллицу)
- `packages/nutausik/tests/unit/service/knowledge.test.ts` — существующий `describe('memorySearch')` с ASCII-кейсами (`vitest`, `zzzz_nonexistent`)

## AC

- [ ] Регресс-тест: `memoryAdd` с уникальным русским словом → `memorySearch` по этому слову возвращает эту запись (не `No results found`).
- [ ] Регресс-тест: `toFtsQuery("лок")` непустой; `toFtsQuery("a-b")` по-прежнему не даёт `no such column`.
- [ ] Регресс-тест: смешанный запрос (кириллица + ASCII) не теряет кириллическую часть.
- [ ] Существующие ASCII-кейсы в `knowledge.test.ts` зелёные; NULL-запрос и «нет токенов» отдают отдельное сообщение, отличное от «нет результатов».
- [ ] `cd packages/nutausik && bun run test tests/unit/service/knowledge.test.ts` и `bun run typecheck` зелёные.

**Priority:** P1

**Version при импорте:** v1.29.0

## Связь

`harness-mcp-client-recovery` (второй дефект того же инцидента), активный таск `roadmap-nutausik-memory-contract` (id 328: контракт памяти и memoryStatus, без изменения процесса).
