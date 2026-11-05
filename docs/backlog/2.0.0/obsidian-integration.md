# Obsidian integration — connect NoCowboy to Obsidian vault via MCP

## Контекст
Интеграция = установить плагин `obsidian-local-rest-api` (MIT, built-in MCP
server) и добавить MCP-запись в `nocowboy.json` (анализ — NUTAUSIK memory #51).
Репозиторного кода нет (audit 2026-10-06: 'planned — no code'). AC1 явно «ручная
проверка MCP» — без запущенного Obsidian vault + плагина неверифицируемо.

## Что делает
- MCP-запись в `nocowboy.json`.
- Коннектор list/read vault.
- Тест изоляции ошибок MCP.

## Точки кода
- `nocowboy.json` — MCP-запись.
- MCP-коннектор list/read.
- `src/mcp/index.ts` — per-client catch (fault-isolation; отдельного теста нет).

## AC
- MCP-коннектор к Obsidian vault отвечает на list/read — ручная проверка MCP (critical).
- Ошибка коннектора не блокирует остальные MCP — `bun test test/nocowboy` (mcp isolation).

## Блокер
Требуется живой Obsidian vault + плагин `obsidian-local-rest-api` для AC1
(ручная/live проверка). AC2 (ошибка коннектора не блокирует остальные MCP) —
свойство MCP fault-isolation (per-client catch в `src/mcp/index.ts`), отдельного
теста нет; при желании — тест MCP-isolation для AC2.

**Priority:** P2
**Version при импорте:** v0.11.0
