# Audit no cowboy profile

> Релиз v1.26.0. Догфудинг: NoCowboy пишется на NoCowboy. Значит аудит обязан знать стек самого харнесса.

> Это **ProjectProfile**, а не StackPack: профиль — композиция паков + конвенции + нативные гейты.

## Контекст

Мы уже догфудим: `audit full`/`release-report`/merge gate работают на самом NoCowboy. Но полного **профиля стека**
NoCowboy ещё нет: аудит видит TS-файлы, но не знает, что это Bun+Turbo monorepo, SolidJS TUI, Effect-сервис,
MCP-сервер на SQLite, tree-sitter/Qdrant индексация и OTel-телеметрия. Без профиля dogfooding остаётся частичным.

## Стек NoCowboy (факты из репозитория)

- **Runtime/build:** Bun 1.3.14, TypeScript 5.8/7 native-preview, Turbo, workspace catalog.
- **TUI/UI:** SolidJS 1.9, `@opentui/core` + `@opentui/solid`, Kobalte, Tailwind 4, Vite 7, `@solidjs/router/meta`.
- **Core/opencode:** Effect 4 beta, AI SDK 6, Hono, MCP SDK, `@libsql/client`, OpenTelemetry, npm arborist, zod.
- **NUTAUSIK (MCP):** `@modelcontextprotocol/sdk`, SQLite (`bun:sqlite`, fallback `better-sqlite3`), commander, execa.
- **Indexing:** tree-sitter (`web-tree-sitter`, `tree-sitter-wasms`), Qdrant, Hono, chokidar, ignore, zod.
- **Plugin/SDK:** Effect, zod; **App:** SolidJS + Vite; **Telemetry:** stub/OTel.
- **Gates:** `bun turbo typecheck`, per-package `bun run test`, `scripts/quality-ratchet.ts`, `scripts/audit-ci.ts`,
  `scripts/verify-roadmap.ts --all`, `docs:check`, `perf:check`, husky pre-commit/pre-push/commit-msg.

## Что делает

- **Detection:** `nocowboy.json`, `packages/opencode`, `packages/nutausik`, `packages/ui`, `bun.lock`, `turbo.json`.
- **Profile:** NoCowboy = набор артефактных профилей: CLI/TUI (`opencode`), MCP service (`nutausik`),
  library/SDK (`plugin`, `sdk/js`), web UI (`app`, `ui`), indexing (`indexing`), telemetry.
- **Rules:** Bun/TS best practices, SolidJS reactivity, Effect error/resource/layer contracts, MCP tool schema/permissions,
  SQLite migrations/transactions, tree-sitter/Qdrant resource limits, OTel PII/retention, CLI/TUI escape injection/secrets.
- **Native gates:** запускает существующие команды и парсит вывод; не переписывает их.
- **Dogfooding:** self-audit на NoCowboy входит в release acceptance; findings по самому харнессу — в общий отчёт.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/stacks/profiles/nocowboy.ts`
- `audit/rules/*`, `audit/semantic/*`, `precision/*`
- `packages/opencode/src/nocowboy/audit/{workflow,release-report}.ts`

## AC

- NoCowboy детектится; профиль активируется автоматически на собственном репозитории.
- Покрыты как минимум CLI/TUI, MCP service, library/SDK, web UI; каждый имеет bad/good кейсы.
- Нативные гейты запускаются и парсятся; провал = finding с evidence.
- Self-audit NoCowboy входит в `docs/audit/<date>-audit.md` и release acceptance.
- Clean-кейсы без FP; неподдержанный артефакт — unchecked, не clean.

**Priority:** P1

**Version при импорте:** v1.26.0
