# Эскалация несёт проект, а не только текст

> Релиз v1.28.0 (P1). В контексте NoCowboy открытая эскалация про PuppetMaster4 читается как своя:
> у записи нет измерения проекта, и агент принимает чужой блокер за локальный.

## Контекст

Схема `escalations` в NUTAUSIK (`packages/nutausik/src/backend/migrations/index.ts`) хранит
`id, severity, source_agent, source_task_id, reason, target, channel, blocking, created_at, ack,
acked_at, resolution, resolved_at, dedup_key` — поля проекта нет. `EscalationCreateInput`
(`packages/nutausik/src/service/escalation.ts`) тоже не принимает проект.

Хранилище при этом проектное: у каждого репозитория свой `.nutausik/nutausik.db`, и MCP-сервер
один на машину (`127.0.0.1:9210`). Но эскалацию создаёт сессия, а не репозиторий: диагностика
чужого проекта из NoCowboy положила запись `25bf574e-5f95-4e2e-8438-3cd8b0c5c391`
(`source_task_id: pm4-verify-deadlock`) в `NoCowboy/app/.nutausik/nutausik.db`, где её и видит
handoff (`packages/nutausik/src/service/handoff.ts:48` кладёт `escalationOpen(be)` в payload).

Наблюдено 2026-11-15: эскалация про PM4 показывалась в TUI NoCowboy как локальная; в базе PM4
её нет (`select count(*)` = 0). В той же базе лежат ещё пять таких записей о других темах
(`backlog-import-guard`, `completion-audit-waves`, `adr-018-trunk-drift-gate`, ...).

## Что делает

1. Миграция: `ALTER TABLE escalations ADD COLUMN project_root TEXT` (nullable — старые записи
   читаются без изменений).
2. `EscalationCreateInput` получает `projectRoot`; `escalationCreate` пишет его в строку, дефолт —
   рабочий каталог сессии. MCP-инструмент пробрасывает проект из контекста вызова.
3. `escalationList`/`escalationOpen` и handoff-payload отдают `projectRoot`.
4. Рендер контекста (prompt) помечает эскалацию, чей `projectRoot` не совпадает с текущим
   репозиторием: `[другой репозиторий: <path>]`. Запись без `projectRoot` остаётся без метки.
5. Ничего не переименовывается и не удаляется: метка — additive.

## Точки кода

- `packages/nutausik/src/backend/migrations/index.ts` — миграция колонки
- `packages/nutausik/src/service/escalation.ts` — `EscalationCreateInput`, `escalationCreate`, `escalationList`
- `packages/nutausik/src/service/handoff.ts` — payload handoff
- `packages/nutausik/src/backend/crud.ts` — insert/select строки
- `packages/opencode/src/nocowboy/session/prompt.ts` — рендер эскалаций в контексте
- `packages/nutausik/tests/unit/backend/crud.test.ts` — тесты жизненного цикла
- `packages/opencode/test/nocowboy/memory-adapter.test.ts` — MCP-адаптер

## AC

- [ ] Новая эскалация хранит `project_root`; значение приходит из контекста сессии.
- [ ] Старые записи без `project_root` читаются и разрешаются как раньше (миграция безопасна).
- [ ] `escalationOpen` и handoff отдают `projectRoot` без потери существующих полей.
- [ ] Рендер контекста помечает эскалацию чужого проекта; своя — без метки.
- [ ] Тест: две эскалации (свой и чужой проект) — метка стоит только у чужой.

**Priority:** P1

**Version при импорте:** v1.28.0

## Проверка

```bash
bun run --cwd packages/nutausik test tests/unit/backend/crud.test.ts
bun run --cwd packages/nutausik typecheck
bun run --cwd packages/opencode test test/nocowboy/memory-adapter.test.ts
```

## Связь

Независим от тикетов рефакторинга. Связан с `route-directive-must-not-stall-the-chain` только
общим принципом: инструмент обязан отличать «моё» от «чужого», иначе агент чинит не свою
проблему.
