# Remove dead PuppetMaster references from nutausik auto-wire and system prompt

## Контекст

MCP-сервер `puppetmaster` выведен из эксплуатации: он в `RETIRED_MCP_SERVERS` (`packages/opencode/src/nocowboy/mcp/audit/constants.ts:13`), отсутствует в активном конфиге (`~/.config/nocowboy/nocowboy.jsonc`, блок `mcp` содержит только `nutausik` + выключенные community-серверы) и в дереве нет `packaging/mcp-servers/puppetmaster`.

Но TS-модуль `PuppetMaster` и его вызовы остались в живом коде:

- `packages/opencode/src/nocowboy/puppetmaster.ts` — модуль (67 строк), детект PM4-проекта по файлам/имени пакета.
- `packages/opencode/src/nocowboy/nutausik-auto-wire.ts:18` — импорт; в `onSessionEnded` ветка `PuppetMaster.isProject(directory)` пишет PM4-контекст в память NUTAUSIK (fire-and-forget).
- `packages/opencode/src/session/system.ts:35` — импорт; блок `:224-236` инжектит PM4-контекст в системный промпт только при `mcpStatus["puppetmaster"]?.status === "connected"` — при отсутствии сервера не выполняется никогда.

Ссылки безвредны (сборка не падает), но это мёртвый вес: код, который не может сработать в текущей конфигурации. Удалять надо парой «модуль + оба вызова», иначе typecheck упадёт.

## Что делает

- Удаляет `packages/opencode/src/nocowboy/puppetmaster.ts`.
- Убирает импорт и ветку `PuppetMaster.isProject(...)` из `nutausik-auto-wire.ts`; `onSessionEnded` продолжает закрывать NUTAUSIK-сессию, сохранять handoff, компактить память и писать метрики.
- Убирает импорт и блок PM4-инъекции из `session/system.ts`.
- Удаляет `packages/opencode/test/nocowboy/puppetmaster-detect.test.ts` (тестирует только удаляемый модуль).

## Что НЕ трогать (иначе сломается MCP-audit)

- `RETIRED_MCP_SERVERS` в `mcp/audit/constants.ts` — список ретайрнутых серверов нужен, пока в чужих конфигах могут оставаться легаси-объявления.
- `test/nocowboy/mcp-audit.test.ts`, `test/nocowboy/mcp-audit-fix.test.ts` — тестируют механику удаления мёртвых MCP; `puppetmaster` там фигурирует как пример.
- `test/nocowboy/config/shipped-mcp-defaults.test.ts` — утверждает, что `puppetmaster` не поставляется; должен остаться зелёным.
- `test/mcp/project-dir.test.ts` — `puppetmaster` там просто произвольное имя в тесте хелпера; можно оставить или заменить на нейтральное, но не удалять тест.
- `docs/features/puppetmaster-*.md` и `scripts/audit-assets-baseline.json` — исторические доки и их baseline.

## Точки кода

- `packages/opencode/src/nocowboy/puppetmaster.ts` — удалить.
- `packages/opencode/src/nocowboy/nutausik-auto-wire.ts:18` и ветка в `onSessionEnded` — удалить.
- `packages/opencode/src/session/system.ts:35` и блок `:224-236` — удалить.
- `packages/opencode/test/nocowboy/puppetmaster-detect.test.ts` — удалить.
- `packages/opencode/src/nocowboy/session/autopilot.ts:190` — только комментарий-упоминание PM4; необязательно, но можно переформулировать.

## AC

1. `grep -rn "PuppetMaster" packages/opencode/src packages/opencode/test` возвращает пусто; строчные упоминания `puppetmaster` остаются только в ретайр-механике и её тестах (осознанно).
2. `onSessionEnded` в `nutausik-auto-wire.ts` по-прежнему закрывает сессию, сохраняет handoff, компактит память и пишет метрики — поведение NUTAUSIK не меняется, кроме удалённой PM4-ветки.
3. Системный промпт собирается без блока PuppetMaster; запуск сессии не деградирует.
4. `bun run typecheck` зелёный.
5. `bun test test/nocowboy/mcp-audit.test.ts test/nocowboy/mcp-audit-fix.test.ts test/nocowboy/config/shipped-mcp-defaults.test.ts` зелёный.

**Priority:** P2

**Version при импорте:** 1.29.0
