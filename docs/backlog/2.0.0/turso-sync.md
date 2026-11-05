# Turso — production SQLite для multi-machine sync

## Контекст
Event-sourcing фундамент есть (`src/sync/`). Turso multi-machine **не реализован**:
ADR Phase 1 blocked. Нужен production SQLite с синхронизацией между машинами.

## Что делает
- `src/sync/turso-sync.ts` — движок push/pull синхронизации.
- CLI: `tausik turso setup/sync/status`.
- Секция `turso` в `NutausikConfig` (url, authToken, syncInterval).

## Точки кода
- `packages/opencode/src/sync/turso-sync.ts` — создать (verify-директива фичи: файл должен существовать).
- `NutausikConfig` — секция `turso`.
- CLI — `tausik turso setup/sync/status`.

## AC
- `packages/opencode/src/sync/turso-sync.ts` существует и реализует push/pull.
- `tausik turso setup/sync/status` — рабочих CLI-команд три.
- `NutausikConfig` содержит секцию `turso` с полями url, authToken, syncInterval.

## Блокер
drizzle-orm/libsql has no subpath — @libsql/client (v0.17.4) установлен, но не может быть интегрирован через Drizzle ORM. Ждём drizzle-orm/libsql export. Подробнее: docs/reference/turso-database-adoption.md

**Priority:** (из roadmap — не задан для этой фичи)
**Version при импорте:** v0.11.0
