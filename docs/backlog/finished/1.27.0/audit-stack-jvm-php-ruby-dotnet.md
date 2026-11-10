# Audit stack jvm php ruby dotnet

> Релиз v1.27.0. Остальные крупные стеки: JVM, PHP, Ruby, .NET.

## Контекст

Чтобы «любой проект» был честным, нужны StackPack'и для JVM/PHP/Ruby/.NET. У Spring, Laravel, Rails, .NET
свои best practices и типичные дефекты, которые общий language pack не покроет.

## Что проверяем

- **Java/Kotlin — Spring Boot:** beans, transactions, JPA N+1, validation, security config, profiles, actuator, DI.
- **Kotlin — Ktor:** routes, plugins, DI, serialization, auth, coroutines.
- **PHP — Laravel:** Eloquent N+1, validation, mass assignment, CSRF, queues, policies, env secrets.
- **PHP — Symfony:** services, DI, validation, security, Doctrine N+1.
- **PHP — RoadRunner:** worker mode, PSR-7/PSR-15, long-lived workers (state leakage, memory), gRPC/HTTP, graceful shutdown, config, metrics.
- **PHP — FrankenPHP:** Caddy worker mode, early hints, Mercure, HTTP/3, TLS, worker state, graceful reload.
- **PHP — Swoole:** coroutines, long-lived workers (state/memory leaks), connection pools, blocking в coroutine, graceful shutdown, signals.
- **PHP — Laravel Octane:** workers (Swoole/RoadRunner/FrankenPHP), state leakage (static/singleton), config cache, queues, file uploads, memory, `octane:reload`, request isolation, auth/session.
- **Ruby — Rails:** ActiveRecord N+1, strong params, CSRF, credentials, jobs, callbacks.
- **C# — .NET:** DI, async/await, EF Core N+1, auth, config, middleware order.
- **Language best practices:** типизация, ошибки, async, ресурсы, null-safety, конкурентность.

## Точки кода

- `packages/opencode/src/nocowboy/audit/stacks/*`
- `audit/rules/*`, `audit/semantic/*`, `precision/*`

## AC

- Spring Boot, Laravel, Rails, .NET, RoadRunner, FrankenPHP, Swoole, Laravel Octane детектируются и имеют bad/good кейсы.
- Ловятся: JPA N+1, mass assignment, Rails N+1, EF N+1, отсутствие auth на admin; state leakage/blocking/отсутствие graceful shutdown в long-lived PHP workers.
- Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
- Отчёт: stack-секция с evidence.

**Priority:** P1

**Version при импорте:** v1.27.0
