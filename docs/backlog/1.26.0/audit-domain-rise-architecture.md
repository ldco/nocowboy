# Audit domain rise architecture

> Релиз v1.26.0. RISE + KISS — архитектурный контракт, применимый к ЛЮБОМУ проекту, не только к PM4.

## Контекст

PuppetMaster4 выработал сильный архитектурный канон: **RISE** (Reliable · Intuitive/Lazy DX · Secure · Efficient)
+ **KISS** (Simple / Zero Overengineering) + Six Iron Laws + правило допуска сущностей. Сейчас это живёт только
в PM4-доках и в MCP-кэше, который дрейфовал. Мы хотим, чтобы эти принципы применялись ко всему ПО, которое
пишется с NoCowboy, и проверялись аудитом, а не оставались прозой.

## Что проверяем (по столпам)

- **R — Reliable:** fail-closed, boot-валидация, атомарные записи, self-healing/rollback, идемпотентность,
  worker lease (нет двойного запуска), миграции с backup/reviewed runner, error contract, отсутствие пустых catch,
  graceful shutdown, zero-BC (retired primitive удалён, не алиас).
- **I — Intuitive / Lazy DX:** config-as-data, один owner на токен/примитив/рецепт, module switch (admin+route+nav),
  canonical primitives, один рецепт новой сущности, compiler-first (strict TS), предсказуемость.
- **S — Secure / Safe by Default:** secrets не в дереве, CSRF, rate limit, server-derived authz, cookie scope,
  CSP/HSTS, egress ledger, fail-closed defaults; связка с `audit-domain-security` и `audit-domain-legal-fz152`.
- **E — Efficient:** бюджеты CWV/bundle/latency, compositor-only motion (без layout-transitions), file-size ceiling
  (200 строк), отсутствие overengineering.
- **KISS:** native platform first, нет необъявленных зависимостей, нет daemon/queue без нужды, правило допуска:
  сущность допустима ⟺ кормит RISE.
- **Zero Backwards Compatibility:** удалять, а не мостить; никаких alias/bridge/legacy-путей.
- **SOLID честно:** SRP/ISP/DIP — да; OCP — сознательно нет (zero-BC); LSP — через контракты.
- **Six Iron Laws** и правило «DEFER ≠ excess».

## Как проверяем

- Детерминированно: размер файлов/функций, dependency direction, no `any`/suppressions/non-null, пустые catch,
  config-as-data, BC-alias/bridge, идемпотентность миграций, необъявленные deps, layout-transitions, дублирование.
- Semantic: архитектурные смелы, god modules, overengineering, границы, error paths, self-healing, DX.
- Вручную: architecture sign-off, ADR review, two-agent attestation — witness/дата.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/rules/architecture/*`
- `packages/opencode/src/nocowboy/audit/semantic/prompts/rise.md`
- `packages/opencode/src/nocowboy/audit/precision/corpus/rise/`
- источник канона: `PuppetMaster4/docs/architecture/pm4-pillars.md`, `docs/contributing/pm4-style-rules.md`

## AC

- Каждый столп RISE и KISS имеет проверку и corpus-кейс.
- PM4-правила A–G отображены на проверки (mapping-таблица), без второй rulebook.
- Домен применяется к любому проекту, не только PM4; отчёт по столпам.
- Clean-кейсы без FP; «compliant» не выдаётся без проверки.
- Тесты на каждый столп и на zero-BC.

**Priority:** P1

**Version при импорте:** v1.26.0
