# Audit release acceptance

> Релиз v1.27.0. Приёмка полной функции, а не заявление о ней.

## Контекст

1.27.0 обязан закрыть исходную задачу: кнопка полного аудита любого проекта в харнессе, реальные находки
по всем фронтам, отчёт в `docs/audit/`. Без отдельной приёмки релиз расползётся на «почти готово».

## Что делает

- Фиксирует release-level чеклист: все домены (ui/ux, design, security, legal/152-ФЗ, api, db, devops/infra, deps, perf, code-quality, docs/config) реализованы и имеют corpus/метрики.
- Фиксирует StackPack-матрицу: JS/TS (Next.js, SvelteKit, Nuxt, React, Vue, Solid, Astro, Remix, Express/Fastify/Nest/Hono, tRPC, Prisma/Drizzle), Python (FastAPI, Django, Flask, SQLAlchemy/Pydantic), Go (net/http, Gin, Echo, Fiber, GORM), Rust (Axum, Actix, SQLx), JVM (Spring Boot, Ktor), PHP (Laravel, Symfony), Ruby (Rails), .NET. Неподдержанный стек — явно unchecked, не clean.
- Кнопка/`/audit` работает в любой момент и после roadmap finish; отчёт пишется в `docs/audit/`.
- Evidence-инвариант: confirmed без evidence/repro не существует; unchecked не выдаётся за clean.
- Прогон на двух эталонных проектах (TS-приложение и Python/Go-сервис) + self-audit NoCowboy.
- Формулировка «лучший» допускается только с приложенными метриками FPSR/DER/ADR и сравнением; иначе — «полный по покрытию, измеренный по качеству».

## Точки кода

- `docs/audit/` (артефакты)
- тестовый harness эталонных проектов
- release notes / `docs/features/`

## AC

- Чеклист всех доменов зелёный; ни один домен не «silent unchecked», включая legal/152-ФЗ, code-quality и infra (nginx/traefik/k8s/terraform).
- StackPack-матрица пройдена; каждый поддержанный фреймворк имеет detection + bad/good + corpus.
- Кнопка и автозапуск после roadmap работают; отчёт в `docs/audit/`.
- Два эталонных проекта + self-audit прогнаны; отчёты приложены.
- Метрики качества приложены; «лучший» либо доказан, либо не заявляется.
- Release notes честно перечисляют ограничения и unchecked-зоны.

**Priority:** P1

**Version при импорте:** v1.27.0
