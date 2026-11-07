# Audit puppetmaster profile

> Релиз v1.26.0. PuppetMaster4 — приоритет №1: поддержка из коробки, дёшево, без мёртвого MCP.

> Это **ProjectProfile**, а не StackPack: профиль — композиция паков + конвенции + нативные гейты.

## Контекст

PM4 — главный проект. Старый `puppetmaster` MCP — мёртвый shell (src удалён, dist остался), никогда не стартует;
его `compressedRules` дрейфовали от `AGENTS.md` и были удалены (`puppetmaster-mcp-no-rule-injection`).
При этом в PM4 уже есть **нативные, авторитетные гейты**: `pnpm run check`, `lint`, `validate:pm4`, `validate:ui`,
`validate:deps`, `test:security`, `test:budgets`. Их не надо переписывать — их надо запускать и парсить.

## Что делает

- **Detection:** `src/project/pm.config.ts` или `src/lib/config/modules.ts`, `package.json.name === "puppetmaster-4"`,
  `svelte.config.js`, `drizzle.config.ts`, `ansible/`, Traefik/Docker-конфиги, `capacitor.config.ts`/`android/`/`ios/`.
- **Static rulebook, не MCP:** читает `docs/contributing/pm4-style-rules.md` (A–G) и `AGENTS.md` как skill;
  никакого кэша правил, никакого второго rulebook.
- **Native gates:** запускает проектные команды и превращает их вывод в findings; PM4 остаётся source of truth.
- **StackPacks:** SvelteKit 2 / Svelte 5 runes / Vite 7 / Tailwind 4, Node 26, SQLite/libSQL, Postgres (planned tier),
  Drizzle, Traefik labels, Docker, Ansible, **Capacitor** (opt-in mobile shell: `capacitor.config.ts`, `android/`, `ios/`).
- **Cheap:** ни одного лишнего процесса; профиль — это конфиг + вызовы существующих гейтов; MCP не нужен.
- **RISE:** связывает PM4-канон с `audit-domain-rise-architecture`.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/stacks/profiles/puppetmaster.ts`
- skill `.nocowboy/skills/puppetmaster/` (rulebook entrypoints)
- gate runner (`pnpm run …`) и parser
- `PuppetMaster4/.nocowboy/nocowboy.jsonc` (без MCP)

## AC

- PM4 детектится по маркерам; профиль активируется автоматически.
- Нативные гейты запускаются и парсятся; провал гейта = finding с evidence.
- Rulebook A–G применяется; RISE-домен связан.
- Capacitor проверяется: appId/webDir, `server.androidScheme: https`, `allowMixedContent: false`, cookies/session/SW parity, plugin permissions, deep links, secure storage, store signing. Если native build не собран — `unchecked`, не clean.
- Ни одного MCP/daemon-процесса; PM4-конфиг без `puppetmaster`.
- Отчёт: PM4-секция, гейты, stack packs, RISE; тест на детекцию и на отсутствие MCP.

**Priority:** P1

**Version при импорте:** v1.26.0
