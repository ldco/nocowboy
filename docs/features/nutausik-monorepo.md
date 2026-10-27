# NUTAUSIK lives in the monorepo and the release binary serves it

> Generated from docs/roadmap.json — part of NoCowboy verification system.

## Description
NUTAUSIK was a runtime dependency with no version contract: 34 calls across 10 NoCowboy source files, and an absolute path in `~/.nocowboy/mcp/launch.json` pointing at a separate `nutausik-js` checkout. The TypeScript port had no CI — the old repository's CI ran only the original Python suite — and the release binary could not find the MCP server at all.

The package now lives in `packages/nutausik` as a workspace member and an `opencode` dependency. The launcher resolves `@nocowboy/<name>` as well as the published `mcp-<name>` convention. A release binary no longer needs a node package or an absolute path: a hidden `__nutausik` entrypoint starts the bundled MCP server in the same binary. SQLite goes through a runtime adapter — `bun:sqlite` inside the binary, `better-sqlite3` for the standalone Node package. `dev.sh` and `packaging/publish.sh` build the package before use, so a checkout never runs a stale server.

The import is files-only. A `git subtree` of the old history added a second root and made `engine-manifest.ts` claim the wrong root commit; the old repository keeps its history, the monorepo keeps one honest root.

## Key files
- `packages/nutausik/package.json`
- `packages/nutausik/src/backend/sqlite.ts`
- `packages/opencode/src/nocowboy/mcp/launcher.ts`
- `packages/opencode/src/index.ts` — hidden `__nutausik` entrypoint
- `packages/opencode/script/build.ts` — `better-sqlite3` stays external
- `packaging/publish.sh`, `dev.sh`

## Verification
- `bun run --cwd packages/nutausik test` — 22 files / 289 tests.
- `packages/opencode/test/nocowboy/nutausik-sqlite.test.ts` — `bun:sqlite` CRUD, pragmas, transaction.
- Compiled binary and `proxy-standalone.mjs` — 55 tools after the purge, 0 web tools, real `nutausik_status` call.
- `bun turbo typecheck --force` — 12/12 packages.
- Startup unchanged (~0.10 s); release binary 144 MB.
