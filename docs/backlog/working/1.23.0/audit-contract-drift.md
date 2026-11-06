# Contract drift: tools, events, permissions, roadmap verify

## Контекст

RENAR Rule 2: код не является источником истины — при расхождении выигрывает
контракт. Сейчас расхождения нигде не проверяются: tool может существовать без
permission-записи, event — без подписчика, команда — без файла, а merged
roadmap-item может иметь `verify: []` и всё равно стать `done` (инцидент
2026-11-06).

Это самый дешёвый класс детерминированных находок с прямым влиянием на
реальные баги, поэтому он входит в P0.

Контракты есть в любом языке: package manifests, route/handler registries, DI
и ORM. TS-реестры — один адаптер, а не модель.

## Что делает

- `tool ↔ handler ↔ permission`: каждый зарегистрированный tool имеет
  permission-запись и обработчик, и наоборот.
- `event emit ↔ subscriber`: emit без подписчика и подписчик без emit — находки
  с allowlist и обоснованием.
- `command/skill registry`: запись без файла и файл без записи.
- `roadmap verify runnable`: verify-директива обязана быть непустой и указывать
  на существующую команду/скрипт; `verify: []` у merged item — находка.
- Per-language adapters: manifests (`package.json`, `pyproject.toml`, `go.mod`,
  `Cargo.toml`, `pom.xml`/`build.gradle`, `composer.json`, `Gemfile`,
  `*.csproj`), route/handler registries, DI/ORM.
- TS-правила `tool ↔ handler ↔ permission` остаются одним из адаптеров.
- Allowlist только с обязательным обоснованием в файле.

## Точки кода

- `packages/opencode/src/nocowboy/tool/registry.ts` — реестр инструментов.
- `packages/opencode/src/nocowboy/permission/rule.ts` — permission-правила.
- `packages/opencode/src/bus/bus-event.ts` — определения событий.
- `packages/opencode/src/nocowboy/commands.ts`, `skills/builtin.ts` — реестры.
- `packages/opencode/src/nocowboy/roadmap/verify.ts` — проверка verify.
- `scripts/verify-roadmap.ts`, `scripts/lib/roadmap-types.ts` — формат и запуск.
- `packages/opencode/src/nocowboy/audit/rules/contract.ts` — правила.
- `packages/opencode/src/nocowboy/audit/languages/` — per-language adapters.
- `packages/opencode/test/nocowboy/audit/contract/` — фикстуры.

## AC

- Tool без permission и permission без tool дают находки; полный реестр — ноль
  (critical).
- Event emit без subscriber и subscriber без emit дают находки с allowlist.
- Roadmap verify: merged item с `verify: []` — находка; verify с
  несуществующей командой/скриптом — находка; runnable verify — чисто
  (critical).
- Дыра 2026-11-06 воспроизведена фикстурой (merged item + `verify: []`) и
  ловится.
- Command/skill registry: запись без файла и файл без записи — находки.
- Python-фикстура (FastAPI route без схемы) и Go-фикстура (handler не
  зарегистрирован) дают находки через adapter; TS-правила проходят прежние
  тесты.
- Каждое правило покрыто фикстурой drift/clean.
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P0
**Version при импорте:** v1.23.0
