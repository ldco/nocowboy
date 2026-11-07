# Audit mcp hygiene

> Релиз v1.25.0. Мёртвый MCP не должен переживать свой пакет.

## Контекст

`mcp-minimize` убрал retired-серверы из shipped defaults, но **per-project config и локальные shells остались**.
Факт: `PuppetMaster4/.nocowboy/nocowboy.jsonc` всё ещё объявлял `puppetmaster` enabled и указывал на
`.../packaging/mcp-servers/puppetmaster/src/index.ts`, которого нет; в `packaging/mcp-servers` лежали
8 retired-shell'ов (constitution, contract-guard, git, hooks, ncp-validator, plugin-registry, ralph, score-engine).
Такой сервер «никогда не включается», но выглядит как рабочий — ровно тот класс мёртвых деклараций, который нельзя
оставлять.

## Что делает

- Проверяет каждый MCP-конфиг (`nocowboy.json`, `.nocowboy/nocowboy.jsonc`): launch path существует, пакет установлен,
  enabled-сервер реально стартует (handshake/TCP), retired/duplicate/никогда-не-стартующие — finding.
- Удаляет мёртвые декларации с отчётом; для community — lazy start по требованию; default — только `nutausik`.
- Проверяет, что `packaging/mcp-servers` не содержит retired-shell'ов.
- Чистит PM4-конфиг (уже сделано вручную) и фиксирует это тестом, чтобы регресс не вернулся.

## Точки кода

- `packages/opencode/src/nocowboy/mcp/{launcher,ports,lifecycle}.ts`
- `packages/opencode/src/nocowboy/config/*`, CLI/TUI `/mcp`
- `packages/opencode/test/nocowboy/config/shipped-mcp-defaults.test.ts`
- `packages/opencode/test/nocowboy/mcp-control.test.ts`
- `.nocowboy/nocowboy.jsonc` (проектные конфиги)

## AC

- Ни один конфиг не содержит MCP с несуществующим launch path; проверка валит коммит/аудит.
- Enabled-сервер стартует; если нет — finding, не тихий disable.
- Retired-имена отсутствуют в конфигах и `packaging/mcp-servers`.
- PM4-конфиг без `puppetmaster`; `packaging/mcp-servers` пуст; тест на регресс.
- Отчёт: список серверов, статус, причина.

**Priority:** P1

**Version при импорте:** v1.25.0
