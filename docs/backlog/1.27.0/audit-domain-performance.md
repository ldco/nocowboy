# Audit domain performance

> Релиз v1.27.0. Производительность — домен с измеримыми бюджетами и трендом.

## Контекст

Аудит не измеряет производительность: Core Web Vitals, bundle, render, latency API, N+1, память, старт,
фоновые задачи. Без бюджетов «полный аудит» пропускает целый класс регрессий.

## Что проверяем

- **Frontend:** Core Web Vitals (LCP/INP/CLS), bundle size, code splitting, tree shaking, images, fonts,
  caching, hydration, SSR/ISR/CSR, streaming, prefetch.
- **Backend/API:** latency p50/p95/p99, throughput, N+1, query count, connection pool, rate limits, timeouts.
- **DB:** медленные запросы, отсутствующие индексы, full scans, блокировки, размер таблиц.
- **Память/старт:** heap, утечки, startup time, cold start, background jobs, queue depth.
- **Ресурсы:** CPU, I/O, сеть, размер контейнера, кэш-хиты.
- **Бюджеты/тренд:** baseline, регресс, сравнение с прошлым прогоном.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/perf/*`
- benchmark runner, baseline
- отчёт: performance-секция

## AC

- Превышение бюджета флагается с числом/процентом.
- Baseline и регресс-тренд работают; CWV/bundle/latency/N+1 покрыты.
- Clean-кейс без находок; отчёт содержит performance-секцию.
- Тесты на бюджет и на регресс.

**Priority:** P1

**Version при импорте:** v1.27.0
