# Audit domain api db

> Релиз v1.26.0. API и БД — не только «роут без схемы»: это весь контракт и весь слой данных.

## Контекст

Contract-правила частично покрывают routes/tools/schemas. Нет REST/gRPC/GraphQL/tRPC/WebSocket/webhooks,
версионирования, ошибок, пагинации, идемпотентности. Нет БД: миграции, индексы, N+1, транзакции, изоляция,
schema drift, backup/restore, retention. Нет ORM-специфики (Prisma/Drizzle/SQLAlchemy/GORM/ActiveRecord/EF).

## Что проверяем

- **API-стили:** REST (статусы, ошибки, пагинация, фильтры, idempotency), gRPC (timeouts, retries, deadlines),
  GraphQL (depth, introspection, N+1, auth per field), tRPC, WebSocket (auth, backpressure), webhooks (signature, replay).
- **Контракт:** OpenAPI/схемы, backward compatibility, версионирование, content-type, CORS, лимиты, mass assignment.
- **БД:** деструктивные миграции, отсутствующие индексы, N+1, границы транзакций, уровень изоляции, schema drift,
  опасные запросы, raw SQL, connection pool, retention, backup/restore, soft delete.
- **ORM:** Prisma/Drizzle/SQLAlchemy/GORM/ActiveRecord/EF — N+1, eager/lazy, транзакции, миграции, raw escape hatches.
- **Совместимость:** breaking change в схеме/API, миграция без rollback, дрейф между кодом и БД.

## Как проверяем

- Детерминированно: схема/миграции/индексы/контракты/пагинация/лимиты.
- Semantic: N+1 в реальных путях, границы транзакций, race, data flow, auth per field.
- Вручную: backup/restore drill, миграционный план — attestation.

## Точки кода

- `packages/opencode/src/nocowboy/audit/contract/*`
- новый `packages/opencode/src/nocowboy/audit/rules/database.ts`
- парсеры SQL/OpenAPI/ORM, тесты и фикстуры

## AC

- Для каждого API-стиля и каждой поддерживаемой БД есть defect/clean кейсы.
- Ловятся: destructive migration, missing index, N+1, schema drift, breaking API change, отсутствие auth на поле/роуте.
- Blocking только при FP=0; отчёт с секциями api/db и evidence.
- Тесты на каждый класс; неподдержанная БД/стиль — unchecked.

**Priority:** P1

**Version при импорте:** v1.26.0
