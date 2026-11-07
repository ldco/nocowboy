# Audit domain api db

> Релиз v1.26.0. API и база данных — два домена, которые сейчас почти не покрыты.

## Контекст

Contract-правила частично покрывают routes/tools/schemas. БД нет вообще: миграции, индексы, N+1,
транзакции, schema drift. API — нет OpenAPI/versioning/error-контракта.

## Что делает

- API: OpenAPI/роуты/схемы, версионирование, коды ошибок, backward compatibility, пагинация, идемпотентность.
- DB: деструктивные миграции, отсутствующие индексы, N+1, границы транзакций, schema drift, опасные запросы.
- Детерминированные правила + semantic reviewer с контекстом; evidence/repro.
- Отчёт: api/db-секции.

## Точки кода

- `packages/opencode/src/nocowboy/audit/contract/*`
- новый `packages/opencode/src/nocowboy/audit/rules/database.ts`
- парсеры SQL/OpenAPI, тесты

## AC

- API/DB defect-кейсы ловятся; clean-кейсы без FP.
- Blocking только при FP=0; отчёт с секциями.
- Тесты на миграцию/индекс/N+1 и на API-контракт.

**Priority:** P1

**Version при импорте:** v1.26.0
