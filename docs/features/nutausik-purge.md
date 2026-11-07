# NUTAUSIK serves only the tools that are used

> Generated from docs/roadmap.json — part of NoCowboy verification system.

## Description
The MCP surface advertised 126 tools, but the session database recorded 6,859 `nutausik_*` calls across only 71 distinct tools. Fifty-five tools were never called, and twelve returned success strings without doing anything — `spec_add` claimed "Spec created" and persisted nothing, `snippet_add` claimed registration and stored nothing.

The surface is now 59 tools: tasks, memory, sessions, handoffs, decisions, acceptance evidence, hierarchy, verify, search and diagnostics. Whole subsystems were removed when they lost their last consumer:

- **Stubs (12):** `spec_*`, `adapt_*`, `brain_classify/publish`, `snippet_*`, `run`, duplicate `session_handoff`.
- **Duplicates of the host (23):** skills (7), stacks (4), brain (5 real tools), config (3), usage (2), model suggestion (1), event readers (2), hud/metrics (2), context injection (1), push tickets (1), self-check (1), dead ends (1), reasoning steps (1).
- **Unused domain surface (36):** roles (5), explore (4), receipts/keys (5), gate mutations (3), qg0 scoring (1), task next/move/replay/block-story (4), session list/open/extend/last-handoff (4), epic show/update (2), loop-close kept.

The package shrank from 89 source files / 7,635 lines to 37 / 4,735, and from 508 tests to 289 immediately after the purge; the suite has since grown back to 24 files / 301 tests. Five dependencies left: `pino`, `sql.js`, `execa`, `@libsql/client`, `@noble/ed25519`, `@noble/hashes`. The deleted modules took their data with them: `skills/` and `stacks/` are gone from the published package.

## Key files
- `packages/nutausik/src/mcp/tools.ts` — 59 declarations
- `packages/nutausik/src/mcp/handlers.ts` — dispatch for 59 tools
- `packages/nutausik/src/backend/sqlite.ts` — runtime SQLite adapter
- `packages/nutausik/package.json` — 0.5.0, four runtime dependencies (@modelcontextprotocol/sdk, better-sqlite3, commander, execa)

## Verification
- `bun run --cwd packages/nutausik typecheck` — clean.
- `bun run --cwd packages/nutausik lint` — clean.
- `bun run --cwd packages/nutausik test` — 24 files / 301 tests.
- MCP `tools/list` — 59 tools, zero web tools.
- Usage basis: 6,859 calls, 71 distinct tools, measured in `~/.local/share/nocowboy/nocowboy-dev.db`.
