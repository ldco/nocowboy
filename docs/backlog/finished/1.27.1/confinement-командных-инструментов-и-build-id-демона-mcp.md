# Confinement командных инструментов и build-id демона MCP

> Релиз v1.27.1. Инцидент 2026-11-09: общий MCP-демон NUTAUSIK пережил апгрейд бинаря и исполнял старый код (удалённый инод), а workspace-lease обходился через `background_process`. Оба дефекта — про целостность харнесса, поэтому один тикет.

## Контекст

**1. Stale-демон MCP.** Фикс схемы `initFreshSchema → initSchema` закоммичен `c5ea5de3ac` (2026-11-09 02:23), бинарь пересобран в 03:21. Но общий MCP-демон nutausik (`pid 7200`, старт 2026-11-08 18:57) продолжал работать из удалённого инода: `/proc/7200/exe -> .../nocowboy (deleted)`. Старый код гонял `initFreshSchema` без миграций, поэтому БД на `schema_version=37` (PuppetMaster4 — 223 задачи, PERSO/CV/HH_package, FABRICA22 ×2, PMS HOPS) отдавали `no such column: feature_id` на каждом вызове, а NoCowboy и `~/.nutausik` на v39 работали — отсюда ложное впечатление «NUTAUSIK то работает, то нет». `McpLifecycle` (`nocowboy/mcp/lifecycle.ts`) сверяет только pid+argv; `NUTAUSIK_VERSION` статичен (`'0.5.0'` в `nutausik/src/version.ts`), поэтому даже `serverInfo.version` апгрейд не выявляет. Разовое лечение — `nocowboy mcp stop nutausik` + `nocowboy mcp start nutausik`; без фикса это повторяется после каждого апгрейда.

**2. Обход workspace-lease.** `assertToolAllowed` (`workspace/lease.ts:667`) перечисляет только `bash`/`task`/`worktree`/`roadmap_audit`/`WRITE_TOOLS`. `background_process` (`nocowboy/tool/background-process.ts:90`, `Tool.define`) падает в сквозной return — произвольная команда с произвольным `workdir` исполняется в обход lease. Одновременно bash для subagent'а передаёт `paths: []` (`lease.ts:669-673`) → `requireLease` отказывает всегда (`lease.ts:648-653`), поэтому subagent не может легально выполнить `rm .tmp-*`/`mkdir`/`git add` в своём worktree. Итог инцидента: модель, получив отказ, ушла в `background_process` + `bun -e` с эскейпингом — тот самый «странный вывод».

## Что делает

**ADR-012 — build-id демона MCP.**
- `packages/opencode/src/index.ts` (ветка `__nutausik`) передаёт `BuildIdentity.id()` в `startMcpServer({ version })`; `startMcpServer` (`nutausik/src/mcp/index.ts`) принимает опциональный `version`, по умолчанию `NUTAUSIK_VERSION`. Демон сообщает build id в `serverInfo.version` (in-band через MCP initialize).
- `McpLifecycle.doStart` пишет sidecar `<name>.build` в `mcpDir()` со значением `BuildIdentity.id()`.
- `McpLifecycle.startOne` перед возвратом «running» сверяет sidecar с текущим `BuildIdentity.id()`; расхождение → `stopOne` + `doStart` под single-flight, затем `waitForPort`.
- Безопасность рестарта: демон stateless на HTTP (отдельный POST на вызов), порт сохранён (`ports.json`), рестарт back-to-back; проверка идёт только из нового процесса, поэтому свой билд не роняется.

**ADR-011 — confinement командных инструментов.** Единое правило для `bash` и `background_process`:
- read-only команда (`isReadOnlyCommand`) → пропуск;
- мутирующая: `owner` → пропуск; `subagent` → разрешить iff корень изоляции (`args.workdir` ?? `input.directory`) внутри childDir и нет доказуемого выхода (абсолютные пути-аргументы резолвятся внутрь, `cd <абс>` наружу отвергается);
- `background_process` добавляется в гейт: `start` — мутирующий (то же правило), `list`/`status`/`logs`/`stop`/`restart` — read-only;
- остаточный риск (`..`-эскейпы, симлинки наружу, `$VAR`/subshell, `bun -e`) ловит пост-фактум `assertTrunkStable` (`lease.ts:563`, вызывается в `roadmap/task-worktree.ts:2015`): дрейф транка вне `isRoadmapWritePath` проваливает merge и называет файлы.

## Точки кода

- `packages/opencode/src/nocowboy/workspace/lease.ts` — `assertToolAllowed`, `requireLease`, `isReadOnlyCommand`, `isWorktreeDirectory`, `inside`
- `packages/opencode/src/tool/tool.ts` — вызов гейта для всех `Tool.define`
- `packages/opencode/src/nocowboy/tool/background-process.ts` — `workdir`, `action`
- `packages/opencode/src/nocowboy/mcp/lifecycle.ts` — `startOne`, `doStart`, `stopOne`
- `packages/opencode/src/nocowboy/mcp/launcher.ts` — `process.execPath __nutausik`
- `packages/opencode/src/nocowboy/build-identity.ts` — `id`, `executableReplaced`, `mismatch`, `health`
- `packages/opencode/src/index.ts` — ветка `__nutausik`
- `packages/nutausik/src/mcp/index.ts` — `startMcpServer`
- `packages/nutausik/src/version.ts` — `NUTAUSIK_VERSION`

## AC

- [ ] `background_process` в гейте: subagent с `workdir` в транке → отказ; `list`/`logs`/`status`/`stop`/`restart` проходят.
- [ ] subagent в своём worktree выполняет `rm`/`mkdir`/`git add` внутри; абсолютный путь вне worktree и `cd` наружу → отказ.
- [ ] демон из удалённого инода распознаётся (sidecar + `serverInfo.version`) и заменяется в `startOne` без ручного `kill`; регрессионный тест.
- [ ] записаны `docs/adr/011-command-tool-confinement.md` и `docs/adr/012-mcp-daemon-build-identity.md`.
- [ ] `bun run typecheck` exit 0; тесты lease/background-process/lifecycle/nutausik-mcp зелёные.

**Priority:** P1

**Version при импорте:** v1.27.1
