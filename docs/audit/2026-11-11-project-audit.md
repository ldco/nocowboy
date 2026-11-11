# NoCowboy 1.26.8 — project audit report

- **Version:** `1.26.8`
- **Generated:** 2026-11-11
- **Layer:** project-audit — scan only (no agent pass)
- **Mode:** `full`
- **Report:** `full`
- **Reference baseline:** working tree
- **Reproduce:** `nocowboy audit project-report --date 2026-11-11 --no-native-gates`

## Executive summary

**Verdict: CRITICAL risk (98/100).** 230 confirmed and 2163 hypothesis finding(s) (confirmed: critical 58, error 22, warning 150, info 0; hypothesis: critical 4, error 35, warning 1612, info 512) over 3241 file(s) in scope.

- Domains: **10/10** checked, **0** unchecked (each named in the coverage map).
- Artifact profiles (RISE): **3** checked, **5** empty, **1** unchecked — a detected scaffold is never a pass.
- StackPacks: **15** detected — 15 checked, 0 empty, 0 unchecked.
- Holes: **3** named unchecked zone(s) and **0** unchecked requirement(s). They are reported, not counted as clean.
- Evidence: **85** confirmed finding(s) have no independent verdict.
- Findings: **2393** total = 2074 from the workflow scan + 319 from the deps, API, DB and profile adapters.
- Top rules: `graph/dead-exports` (723), `asset/markdown-stale-reference` (315), `asset/css-magic-spacing` (303).
- Agent pass: **not run** (scan-only artifact; the agent section says so). Cost: 0 cell(s), $0.0000, 0 cache hit(s).
- Trend vs `2026-11-09`: findings 2006 → 2393 (+387 worse), risk not recorded in the previous artifact. Note: the previous run recorded no per-domain status (older artifact), so only the totals are compared.

This report is generated from one run of the audit engine. A domain marked `unchecked` did not run: the absence of findings there is a gap in coverage, not evidence of quality.

## Risk score

- Score: **98/100** — band **critical** (2944 raw point(s)).
- Bands: low < 20, moderate < 40, elevated < 60, high < 80, critical ≥ 80.

| driver | count | points |
| --- | ---: | ---: |
| confirmed findings | 230 | 1162 |
| hypothesis findings | 2163 | 1694 |
| unchecked domains | 0 | 0 |
| named unchecked zones | 3 | 3 |
| confirmed findings without an independent verdict | 85 | 85 |

Method: points = confirmed findings (critical 10, error 6, warning 3, info 1 each) + hypothesis findings (critical 3, error 2, warning 1, info 0 each) + 4 per unchecked domain + 1 per named unchecked zone + 1 per confirmed finding without an independent verdict. score = round(100 × points ÷ (points + 50)). Higher is worse; 0 means nothing was found in a run that covered every domain.

## Coverage map

### Domains

Domain counts are per-domain scope and may overlap: one finding can belong to several domains (a markup finding is both UI/UX and design), so the column does not sum to the run total.

| domain | status | files | findings | confirmed | named holes | detail |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `ui-ux` UI/UX | checked | 2309 | 285 | 23 | 17 | `## UI/UX and accessibility (WCAG 2.2)` |
| `design` Design | checked | 65 | 973 | 187 | 1 | `## Design & Styles` |
| `security` Security | checked | — | 21 | 8 | 6 | `## Security` |
| `legal` Legal and 152-FZ | checked | 3280 | 2 | 0 | 34 | `## Legal (152-ФЗ)` |
| `api` API | checked | 2470 | 126 | 0 | 2 | `## API` |
| `db` Database | checked | 2470 | 24 | 0 | 6 | `## Database` |
| `devops` DevOps and infrastructure | checked | 2 | 8 | 0 | 0 | `## DevOps` |
| `deps` Dependencies | checked | — | 145 | 145 | 139 | `## Dependency audit (supply chain)` |
| `perf` Performance | checked | 82 | 0 | 0 | 22 | `## Performance` |
| `code-quality` Code quality | checked | — | 5569 | 5569 | 0 | `## Code quality` |

### Artifact profiles (RISE applied per profile)

| profile | status | files | findings | checks run | note |
| --- | --- | ---: | ---: | --- | --- |
| `web` Web application | checked | 464 | 0 | 4/4 | — |
| `puppetmaster` PuppetMaster 4 project | empty | 0 | 0 | 0/3 | not detected in this tree |
| `cli` CLI / TUI | checked | 2219 | 35 | 3/3 | — |
| `mcp` Service / MCP | checked | 2218 | 0 | 1/2 | — |
| `library` Library / SDK | unchecked | 0 | 0 | 0/0 | scaffold: no API-surface/semver differ yet; intended checks are exported-symbol drift, semver on a breaking change, global mutable state, error-contract shape and supply chain |
| `desktop` Desktop (webview or native GUI) | empty | 0 | 0 | 0/0 | not detected in this tree |
| `mobile` Mobile | empty | 0 | 0 | 0/0 | not detected in this tree |
| `data` Data / ML | empty | 0 | 0 | 0/0 | not detected in this tree |
| `embedded` Embedded / OS | empty | 0 | 0 | 0/0 | not detected in this tree |

### StackPacks

| pack | package | language | frameworks | status | findings | note |
| --- | --- | --- | --- | --- | ---: | --- |
| `bun` | `.` | typescript | bun | checked | 0 | — |
| `solid` | `.` | typescript | solid-js | checked | 0 | — |
| `bun` | `packages/app` | typescript | bun | checked | 0 | — |
| `solid` | `packages/app` | typescript | solid-js | checked | 0 | — |
| `vite` | `packages/app` | typescript | vite | checked | 0 | — |
| `bun` | `packages/core` | typescript | bun | checked | 0 | — |
| `bun` | `packages/llm` | typescript | bun | checked | 0 | — |
| `hono` | `packages/nocowboy-indexing` | typescript | hono | checked | 0 | — |
| `bun` | `packages/opencode` | typescript | bun | checked | 0 | — |
| `drizzle` | `packages/opencode` | typescript | drizzle-orm | checked | 0 | — |
| `solid` | `packages/opencode` | typescript | solid-js | checked | 0 | — |
| `bun` | `packages/ui` | typescript | bun | checked | 0 | — |
| `solid` | `packages/ui` | typescript | solid-js | checked | 0 | — |
| `vite` | `packages/ui` | typescript | vite | checked | 0 | — |
| `bun` | `script/upstream` | typescript | bun | checked | 0 | — |

Every detected StackPack ran its rules. Rule evidence is in `## Stack packs`.

## Previous run comparison

- Previous run: `docs/audit/2026-11-09-audit.json`

| metric | previous | current | delta |
| --- | ---: | ---: | ---: |
| total findings | 2006 | 2393 | +387 worse |
| confirmed findings | 85 | 230 | +145 worse |
| hypothesis findings | 1921 | 2163 | +242 worse |
| unchecked zones | 7 | 3 | -4 better |
| unchecked domains | n/a | 0 | n/a |
| risk score (higher is worse) | n/a | 98 (critical) | n/a |

Note: the previous run recorded no per-domain status (older artifact), so only the totals are compared.

## RISE per profile

A profile instantiates the RISE pillars for one artifact kind. A profile check is never universal, so it is reported here and not in the pillar tables.

| profile | status | files | findings | checks run | note |
| --- | --- | ---: | ---: | --- | --- |
| `web` Web application | checked | 464 | 0 | 4/4 | — |
| `cli` CLI / TUI | checked | 2219 | 35 | 3/3 | — |
| `mcp` Service / MCP | checked | 2218 | 0 | 1/2 | — |
| `library` Library / SDK | unchecked | 0 | 0 | 0/0 | scaffold: no API-surface/semver differ yet; intended checks are exported-symbol drift, semver on a breaking change, global mutable state, error-contract shape and supply chain |

- `cli` `rise/cli-escape-injection`: 35 finding(s) — untrusted output is written to the terminal without escaping

## MCP hygiene

Config surfaces audited: **1** — `nocowboy.json`

Servers: none declared.

Declaration findings: none in the surfaces audited.

Tool-level checks (RISE MCP profile): **checked** — 1/2 check(s) ran over 2218 file(s), 0 finding(s).

## Findings with evidence, repro and trend

### Confirmed (230)

- `packages/llm/src/route/transport/http.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 3 file(s): packages/llm/src/route/transport/http.ts -> packages/llm/src/route/transport/index.ts -> packages/llm/src/route/transport/http.ts
  - evidence: import cycle: packages/llm/src/route/transport/http.ts -> packages/llm/src/route/transport/index.ts -> packages/llm/src/route/transport/http.ts
  - evidence: cycle members: packages/llm/src/route/transport/http.ts, packages/llm/src/route/transport/index.ts, packages/llm/src/route/transport/websocket.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/nocowboy-indexing/src/indexing/interfaces/manager.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/nocowboy-indexing/src/indexing/interfaces/manager.ts -> packages/nocowboy-indexing/src/indexing/interfaces/telemetry.ts -> packages/nocowboy-indexing/src/indexing/interfaces/manager.ts
  - evidence: import cycle: packages/nocowboy-indexing/src/indexing/interfaces/manager.ts -> packages/nocowboy-indexing/src/indexing/interfaces/telemetry.ts -> packages/nocowboy-indexing/src/indexing/interfaces/manager.ts
  - evidence: cycle members: packages/nocowboy-indexing/src/indexing/interfaces/manager.ts, packages/nocowboy-indexing/src/indexing/interfaces/telemetry.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/nutausik/src/mcp/index.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/nutausik/src/mcp/index.ts -> packages/nutausik/src/mcp/tools.ts -> packages/nutausik/src/mcp/index.ts
  - evidence: import cycle: packages/nutausik/src/mcp/index.ts -> packages/nutausik/src/mcp/tools.ts -> packages/nutausik/src/mcp/index.ts
  - evidence: cycle members: packages/nutausik/src/mcp/index.ts, packages/nutausik/src/mcp/tools.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/config/agent.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 8 file(s): packages/opencode/src/config/agent.ts -> packages/opencode/src/config/config.ts -> packages/opencode/src/config/agent.ts
  - evidence: import cycle: packages/opencode/src/config/agent.ts -> packages/opencode/src/config/config.ts -> packages/opencode/src/config/agent.ts
  - evidence: cycle members: packages/opencode/src/config/agent.ts, packages/opencode/src/config/command.ts, packages/opencode/src/config/config.ts, packages/opencode/src/nocowboy/config/config.ts, packages/opencode/src/nocowboy/ignore-migrator.ts, packages/opencode/src/nocowboy/mcp-migrator.ts, packages/opencode/src/nocowboy/modes-migrator.ts, packages/opencode/src/nocowboy/workflows-migrator.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/nocowboy/audit/registry.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 3 file(s): packages/opencode/src/nocowboy/audit/registry.ts -> packages/opencode/src/nocowboy/audit/rules/duplication.ts -> packages/opencode/src/nocowboy/audit/registry.ts
  - evidence: import cycle: packages/opencode/src/nocowboy/audit/registry.ts -> packages/opencode/src/nocowboy/audit/rules/duplication.ts -> packages/opencode/src/nocowboy/audit/registry.ts
  - evidence: cycle members: packages/opencode/src/nocowboy/audit/registry.ts, packages/opencode/src/nocowboy/audit/rules/duplication.ts, packages/opencode/src/nocowboy/audit/rules/graph.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx -> packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-provider.tsx -> packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx
  - evidence: import cycle: packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx -> packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-provider.tsx -> packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx
  - evidence: cycle members: packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx, packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-provider.tsx
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/nocowboy/commands.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 3 file(s): packages/opencode/src/nocowboy/commands.ts -> packages/opencode/src/nocowboy/help-command.ts -> packages/opencode/src/nocowboy/help.ts -> packages/opencode/src/nocowboy/commands.ts
  - evidence: import cycle: packages/opencode/src/nocowboy/commands.ts -> packages/opencode/src/nocowboy/help-command.ts -> packages/opencode/src/nocowboy/help.ts -> packages/opencode/src/nocowboy/commands.ts
  - evidence: cycle members: packages/opencode/src/nocowboy/commands.ts, packages/opencode/src/nocowboy/help-command.ts, packages/opencode/src/nocowboy/help.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/nocowboy/knowledge-graph/index.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 3 file(s): packages/opencode/src/nocowboy/knowledge-graph/index.ts -> packages/opencode/src/nocowboy/knowledge-graph/summary.ts -> packages/opencode/src/nocowboy/knowledge-graph/layers.ts -> packages/opencode/src/nocowboy/knowledge-graph/index.ts
  - evidence: import cycle: packages/opencode/src/nocowboy/knowledge-graph/index.ts -> packages/opencode/src/nocowboy/knowledge-graph/summary.ts -> packages/opencode/src/nocowboy/knowledge-graph/layers.ts -> packages/opencode/src/nocowboy/knowledge-graph/index.ts
  - evidence: cycle members: packages/opencode/src/nocowboy/knowledge-graph/index.ts, packages/opencode/src/nocowboy/knowledge-graph/layers.ts, packages/opencode/src/nocowboy/knowledge-graph/summary.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/provider/provider.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/opencode/src/provider/provider.ts -> packages/opencode/src/provider/transform.ts -> packages/opencode/src/provider/provider.ts
  - evidence: import cycle: packages/opencode/src/provider/provider.ts -> packages/opencode/src/provider/transform.ts -> packages/opencode/src/provider/provider.ts
  - evidence: cycle members: packages/opencode/src/provider/provider.ts, packages/opencode/src/provider/transform.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/session/message-v2.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/opencode/src/session/message-v2.ts -> packages/opencode/src/session/session.sql.ts -> packages/opencode/src/session/message-v2.ts
  - evidence: import cycle: packages/opencode/src/session/message-v2.ts -> packages/opencode/src/session/session.sql.ts -> packages/opencode/src/session/message-v2.ts
  - evidence: cycle members: packages/opencode/src/session/message-v2.ts, packages/opencode/src/session/session.sql.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/session/run-state.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/opencode/src/session/run-state.ts -> packages/opencode/src/session/session.ts -> packages/opencode/src/session/run-state.ts
  - evidence: import cycle: packages/opencode/src/session/run-state.ts -> packages/opencode/src/session/session.ts -> packages/opencode/src/session/run-state.ts
  - evidence: cycle members: packages/opencode/src/session/run-state.ts, packages/opencode/src/session/session.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/plugin/src/facade.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/plugin/src/facade.ts -> packages/plugin/src/index.ts -> packages/plugin/src/facade.ts
  - evidence: import cycle: packages/plugin/src/facade.ts -> packages/plugin/src/index.ts -> packages/plugin/src/facade.ts
  - evidence: cycle members: packages/plugin/src/facade.ts, packages/plugin/src/index.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/ui/src/components/markdown-stream.ts:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/ui/src/components/markdown-stream.ts -> packages/ui/src/nocowboy/markdown-stable-blocks.ts -> packages/ui/src/components/markdown-stream.ts
  - evidence: import cycle: packages/ui/src/components/markdown-stream.ts -> packages/ui/src/nocowboy/markdown-stable-blocks.ts -> packages/ui/src/components/markdown-stream.ts
  - evidence: cycle members: packages/ui/src/components/markdown-stream.ts, packages/ui/src/nocowboy/markdown-stable-blocks.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/ui/src/nocowboy/markdown-mermaid-actions.tsx:1` **error** confirmed `any/graph/import-cycles` — import cycle across 2 file(s): packages/ui/src/nocowboy/markdown-mermaid-actions.tsx -> packages/ui/src/nocowboy/markdown-mermaid.ts -> packages/ui/src/nocowboy/markdown-mermaid-actions.tsx
  - evidence: import cycle: packages/ui/src/nocowboy/markdown-mermaid-actions.tsx -> packages/ui/src/nocowboy/markdown-mermaid.ts -> packages/ui/src/nocowboy/markdown-mermaid-actions.tsx
  - evidence: cycle members: packages/ui/src/nocowboy/markdown-mermaid-actions.tsx, packages/ui/src/nocowboy/markdown-mermaid.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/components/approvals-tray.tsx:1` **warning** confirmed `any/graph/layer-violations` — UI layer imports API layer: packages/app/src/components/approvals-tray.tsx -> packages/app/src/api/types.ts
  - evidence: from layer: UI (packages/app/src/components/approvals-tray.tsx)
  - evidence: to layer: API (packages/app/src/api/types.ts)
  - evidence: exact import edge: packages/app/src/components/approvals-tray.tsx -> packages/app/src/api/types.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/components/status-pill.tsx:1` **warning** confirmed `any/graph/layer-violations` — UI layer imports API layer: packages/app/src/components/status-pill.tsx -> packages/app/src/api/types.ts
  - evidence: from layer: UI (packages/app/src/components/status-pill.tsx)
  - evidence: to layer: API (packages/app/src/api/types.ts)
  - evidence: exact import edge: packages/app/src/components/status-pill.tsx -> packages/app/src/api/types.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/cli/cmd/tui/util/transcript.ts:1` **warning** confirmed `any/graph/layer-violations` — UI layer imports Data layer: packages/opencode/src/cli/cmd/tui/util/transcript.ts -> packages/opencode/src/cli/cmd/tui/util/model.ts
  - evidence: from layer: UI (packages/opencode/src/cli/cmd/tui/util/transcript.ts)
  - evidence: to layer: Data (packages/opencode/src/cli/cmd/tui/util/model.ts)
  - evidence: exact import edge: packages/opencode/src/cli/cmd/tui/util/transcript.ts -> packages/opencode/src/cli/cmd/tui/util/model.ts
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/core/src/models-snapshot.js:1` **warning** confirmed `typescript/language/typescript/ts-suppress-type-checking` — type checking is suppressed for the next line or the whole file
  - evidence: // @ts-nocheck
  - repro: `scan packages/core/src/models-snapshot.js with language pack typescript/ts-suppress-type-checking`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/core/test/plugin/provider-cloudflare-ai-gateway.test.ts:124` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "env-token",
  - evidence: apiKey: "auth-token",
  - evidence: apiKey: "cf-aig-token" })
  - repro: `scan packages/core/test/plugin/provider-cloudflare-ai-gateway.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/core/test/plugin/provider-cloudflare-workers-ai.test.ts:183` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "auth-key",
  - repro: `scan packages/core/test/plugin/provider-cloudflare-workers-ai.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/core/test/plugin/provider-gateway.test.ts:52` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "test-key" },
  - evidence: apiKey: "test-key" }])
  - repro: `scan packages/core/test/plugin/provider-gateway.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/core/test/plugin/provider-gitlab.test.ts:101` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "configured-token",
  - repro: `scan packages/core/test/plugin/provider-gitlab.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/core/test/plugin/provider-nocowboy.test.ts:105` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "stored-token" }, request: {} },
  - evidence: apiKey: "authenticated-token", nocowboyOrganizationId: "authenticated-org" },
  - repro: `scan packages/core/test/plugin/provider-nocowboy.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/core/test/plugin/provider-opencode.test.ts:116` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "configured" },
  - repro: `scan packages/core/test/plugin/provider-opencode.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/auth-options.types.ts:24` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "sk-test" })
  - evidence: apiKey: "sk-test", headers: { "x-source": "test" } })
  - evidence: apiKey: "sk-test", auth })
  - evidence: apiKey: "sk-test", auth: RuntimeAuth.bearer("oauth-token") })
  - evidence: apiKey: "azure-key", resourceName: "resource" })
  - evidence: apiKey: "azure-key", auth: RuntimeAuth.header("api-key", "override") })
  - repro: `scan packages/llm/test/auth-options.types.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/exports.test.ts:40` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "fixture" })).toMatchObject({
  - repro: `scan packages/llm/test/exports.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/provider/bedrock-converse.test.ts:58` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "test-bearer",
  - repro: `scan packages/llm/test/provider/bedrock-converse.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/provider/cloudflare.test.ts:27` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "test-token",
  - evidence: apiKey: "provider-token",
  - repro: `scan packages/llm/test/provider/cloudflare.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/provider/gigachat.test.ts:14` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "test-giga-token" })
  - evidence: apiKey: "test-giga-token",
  - repro: `scan packages/llm/test/provider/gigachat.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/provider/openai-chat.test.ts:61` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "fixture", // kilocode_change
  - evidence: apiKey: "azure-key",
  - evidence: apiKey: "fresh-key", headers: { authorization: "Bearer stale" } }),
  - repro: `scan packages/llm/test/provider/openai-chat.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/provider/openai-compatible-chat.test.ts:19` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "test-key",
  - evidence: apiKey: "test-key" })
  - repro: `scan packages/llm/test/provider/openai-compatible-chat.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/provider/openai-responses.test.ts:182` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "azure-key",
  - evidence: apiKey: "fixture", // kilocode_change
  - repro: `scan packages/llm/test/provider/openai-responses.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/provider/openrouter.test.ts:11` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "test-key" })
  - evidence: apiKey: "test-key",
  - repro: `scan packages/llm/test/provider/openrouter.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/llm/test/tool.types.ts:7` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "fixture" }),
  - repro: `scan packages/llm/test/tool.types.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/nocowboy-indexing/test/nocowboy/indexing/config-manager.test.ts:90` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "kilo-token",
  - repro: `scan packages/nocowboy-indexing/test/nocowboy/indexing/config-manager.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/nocowboy-indexing/test/nocowboy/indexing/embedders/kilo.test.ts:23` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "test-token",
  - repro: `scan packages/nocowboy-indexing/test/nocowboy/indexing/embedders/kilo.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/specs/v2/api.ts:1` **warning** confirmed `typescript/language/typescript/ts-suppress-type-checking` — type checking is suppressed for the next line or the whole file
  - evidence: // @ts-nocheck
  - repro: `scan packages/opencode/specs/v2/api.ts with language pack typescript/ts-suppress-type-checking`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/src/cli/cmd/debug/agent.ts:109` **error** confirmed `typescript/language/typescript/ts-dynamic-eval` — dynamic evaluation executes arbitrary code from string input
  - evidence: new Function(`return (${trimmed})`)()
  - repro: `scan packages/opencode/src/cli/cmd/debug/agent.ts with language pack typescript/ts-dynamic-eval`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/test/account/service.test.ts:196` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: access_token: "at_new",
  - repro: `scan packages/opencode/test/account/service.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/opencode/test/config/config.test.ts:631` **critical** confirmed `typescript/language/typescript/ts-hardcoded-secret` — credential literal is committed to the repository
  - evidence: apiKey: "{env:NOCOWBOY_CONSOLE_TOKEN}" } } },
  - repro: `scan packages/opencode/test/config/config.test.ts with language pack typescript/ts-hardcoded-secret`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- … 190 more finding(s) are listed in the JSON sidecar

### Hypothesis (2163)

- `packages/app/src/api/client.ts:17` **warning** hypothesis `any/graph/dead-exports` — export `DIRECTORY_HEADER` has no consumer outside the entrypoint allowlist
  - evidence: exported as `DIRECTORY_HEADER`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/client.ts:31` **warning** hypothesis `any/graph/dead-exports` — export `EventHandler` has no consumer outside the entrypoint allowlist
  - evidence: exported as `EventHandler`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/client.ts:33` **warning** hypothesis `any/graph/dead-exports` — export `VoiceUpload` has no consumer outside the entrypoint allowlist
  - evidence: exported as `VoiceUpload`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/client.ts:40` **warning** hypothesis `any/graph/dead-exports` — export `PushSubscriptionInput` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PushSubscriptionInput`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/client.ts:82` **warning** hypothesis `any/graph/dead-exports` — export `ApiClientOptions` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ApiClientOptions`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:14` **warning** hypothesis `any/graph/dead-exports` — export `SessionModel` has no consumer outside the entrypoint allowlist
  - evidence: exported as `SessionModel`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:53` **warning** hypothesis `any/graph/dead-exports` — export `QuestionOption` has no consumer outside the entrypoint allowlist
  - evidence: exported as `QuestionOption`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:61` **warning** hypothesis `any/graph/dead-exports` — export `QuestionInfo` has no consumer outside the entrypoint allowlist
  - evidence: exported as `QuestionInfo`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:133` **warning** hypothesis `any/graph/dead-exports` — export `PromptTextPart` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PromptTextPart`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:140` **warning** hypothesis `any/graph/dead-exports` — export `PromptFilePart` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PromptFilePart`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:148` **warning** hypothesis `any/graph/dead-exports` — export `PromptAgentPart` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PromptAgentPart`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:154` **warning** hypothesis `any/graph/dead-exports` — export `PromptSubtaskPart` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PromptSubtaskPart`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:174` **warning** hypothesis `any/graph/dead-exports` — export `SessionCreateModel` has no consumer outside the entrypoint allowlist
  - evidence: exported as `SessionCreateModel`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/api/types.ts:189` **warning** hypothesis `any/graph/dead-exports` — export `ProviderModelInfo` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ProviderModelInfo`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/push.ts:11` **warning** hypothesis `any/graph/dead-exports` — export `PushEnvironment` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PushEnvironment`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/worker.ts:14` **warning** hypothesis `any/graph/dead-exports` — export `PrecacheConfig` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PrecacheConfig`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/worker.ts:21` **warning** hypothesis `any/graph/dead-exports` — export `InstallEvent` has no consumer outside the entrypoint allowlist
  - evidence: exported as `InstallEvent`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/worker.ts:23` **warning** hypothesis `any/graph/dead-exports` — export `FetchEvent` has no consumer outside the entrypoint allowlist
  - evidence: exported as `FetchEvent`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/worker.ts:28` **warning** hypothesis `any/graph/dead-exports` — export `PushEvent` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PushEvent`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/worker.ts:32` **warning** hypothesis `any/graph/dead-exports` — export `NotificationClickEvent` has no consumer outside the entrypoint allowlist
  - evidence: exported as `NotificationClickEvent`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/worker.ts:36` **warning** hypothesis `any/graph/dead-exports` — export `WorkerClient` has no consumer outside the entrypoint allowlist
  - evidence: exported as `WorkerClient`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/pwa/worker.ts:116` **warning** hypothesis `any/graph/dead-exports` — export `PushPayload` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PushPayload`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/routes/composer.tsx:10` **warning** hypothesis `any/graph/dead-exports` — export `ComposerPanelProps` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ComposerPanelProps`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/control-plane.ts:13` **warning** hypothesis `any/graph/dead-exports` — export `SessionRow` has no consumer outside the entrypoint allowlist
  - evidence: exported as `SessionRow`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/control-plane.ts:29` **warning** hypothesis `any/graph/dead-exports` — export `WakePhase` has no consumer outside the entrypoint allowlist
  - evidence: exported as `WakePhase`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/control-plane.ts:31` **warning** hypothesis `any/graph/dead-exports` — export `WakeStatus` has no consumer outside the entrypoint allowlist
  - evidence: exported as `WakeStatus`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/control-plane.ts:69` **warning** hypothesis `any/graph/dead-exports` — export `ControlPlaneOptions` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ControlPlaneOptions`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/draft-store.ts:29` **warning** hypothesis `any/graph/dead-exports` — export `DRAFT_KEY_PREFIX` has no consumer outside the entrypoint allowlist
  - evidence: exported as `DRAFT_KEY_PREFIX`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/keyboard.ts:11` **warning** hypothesis `any/graph/dead-exports` — export `COMPOSER_INPUT_MAX_PX` has no consumer outside the entrypoint allowlist
  - evidence: exported as `COMPOSER_INPUT_MAX_PX`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/keyboard.ts:12` **warning** hypothesis `any/graph/dead-exports` — export `COMPOSER_INPUT_MIN_PX` has no consumer outside the entrypoint allowlist
  - evidence: exported as `COMPOSER_INPUT_MIN_PX`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/keyboard.ts:16` **warning** hypothesis `any/graph/dead-exports` — export `ViewportMetrics` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ViewportMetrics`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/keyboard.ts:32` **warning** hypothesis `any/graph/dead-exports` — export `InputHeight` has no consumer outside the entrypoint allowlist
  - evidence: exported as `InputHeight`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/keyboard.ts:49` **warning** hypothesis `any/graph/dead-exports` — export `KeyboardWindow` has no consumer outside the entrypoint allowlist
  - evidence: exported as `KeyboardWindow`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/prompt-composer.ts:19` **warning** hypothesis `any/graph/dead-exports` — export `ComposerStatus` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ComposerStatus`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/prompt-composer.ts:21` **warning** hypothesis `any/graph/dead-exports` — export `ComposerAttachment` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ComposerAttachment`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/prompt-composer.ts:51` **warning** hypothesis `any/graph/dead-exports` — export `AttachmentInput` has no consumer outside the entrypoint allowlist
  - evidence: exported as `AttachmentInput`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/prompt-composer.ts:59` **warning** hypothesis `any/graph/dead-exports` — export `ComposerApi` has no consumer outside the entrypoint allowlist
  - evidence: exported as `ComposerApi`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/prompt-composer.ts:61` **warning** hypothesis `any/graph/dead-exports` — export `BusyPolicy` has no consumer outside the entrypoint allowlist
  - evidence: exported as `BusyPolicy`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/prompt-composer.ts:63` **warning** hypothesis `any/graph/dead-exports` — export `PromptComposerOptions` has no consumer outside the entrypoint allowlist
  - evidence: exported as `PromptComposerOptions`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- `packages/app/src/state/prompt-composer.ts:76` **warning** hypothesis `any/graph/dead-exports` — export `DEFAULT_MAX_ATTACHMENT_BYTES` has no consumer outside the entrypoint allowlist
  - evidence: exported as `DEFAULT_MAX_ATTACHMENT_BYTES`
  - evidence: no incoming import or call edge outside the entrypoint allowlist
  - repro: `bun scripts/graph-audit.ts`
  - cost: deterministic rule scan — 0 model calls
  - trend: known
- … 2123 more finding(s) are listed in the JSON sidecar

## Run summary

- Findings: **2393** (confirmed 230, hypothesis 2163, confirmed share 9.6%)
- Unchecked domains: **0** of 10; unchecked zones: **3**
- Graph: 3228 source file(s), 3224 with structured AST, 1110 finding(s)
- Self re-exports: **201** statement(s) in 201 file(s) — namespace convention, non-blocking coverage
- nocowboy profile: 6 artifact(s) checked, 0 unchecked, gates 0 passed, 0 failed, 22 unchecked, 19 finding(s)

## Audit quality gate (self-audit)

- Status: **PASS**
- Targets: precision ≥ 0.5, recall ≥ 0.8, FPSR ≤ 0.5
- Overall: **73** case(s) — precision 92.5%, recall 100.0%, FPSR 7.5%
- Coverage: domains **14/14**, StackPacks **47/47**, profiles **17/17**
- Evidence invariant: **85** confirmed finding(s) checked, **0** violation(s)
- Trend: previous `qg_483083d89e355068`, current `qg_483083d89e355068`; regressions: 0; scopes without a previous run: 0 (unchecked, not "improved")

### Domains

| domain | cases | precision | recall | FPSR | status |
| --- | ---: | ---: | ---: | ---: | --- |
| a11y | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| api-db | 9 (6c/3d) | 100.0% | 100.0% | 0.0% | covered |
| code-quality | 15 (8c/7d) | 100.0% | 100.0% | 0.0% | covered |
| deps | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| design | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| devops | 4 (2c/2d) | 66.7% | 100.0% | 33.3% | covered |
| docs-config | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| legal | 9 (4c/5d) | 83.3% | 100.0% | 16.7% | covered |
| logic | 3 (1c/2d) | 100.0% | 100.0% | 0.0% | covered |
| mcp | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| perf | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| rise | 3 (1c/2d) | 100.0% | 100.0% | 0.0% | covered |
| security | 15 (6c/9d) | 90.0% | 100.0% | 10.0% | covered |
| ui-ux | 3 (2c/1d) | 100.0% | 100.0% | 0.0% | covered |

### StackPack corpora

| pack | cases | precision | recall | FPSR | status |
| --- | ---: | ---: | ---: | ---: | --- |
| actix | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| astro | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| axum | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| bun | 3 (1c/2d) | 100.0% | 100.0% | 0.0% | covered |
| capacitor | 7 (1c/6d) | 100.0% | 100.0% | 0.0% | covered |
| dioxus | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| dotnet | 7 (2c/5d) | 100.0% | 100.0% | 0.0% | covered |
| drizzle | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| echo | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| egui | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |
| express | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |
| fastapi | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |
| fastify | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| fiber | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| flutter | 7 (1c/6d) | 100.0% | 100.0% | 0.0% | covered |
| frankenphp | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| gin | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |
| go-net-http | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |
| gorm | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| hono | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| iced | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| koa | 9 (1c/8d) | 100.0% | 100.0% | 0.0% | covered |
| laravel | 6 (2c/4d) | 100.0% | 100.0% | 0.0% | covered |
| laravel-octane | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| leptos | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| nest | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| nextjs | 10 (1c/9d) | 100.0% | 100.0% | 0.0% | covered |
| nuxt | 10 (1c/9d) | 100.0% | 100.0% | 0.0% | covered |
| phoenix | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |
| prisma | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| pydantic | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| rails | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| react | 6 (1c/5d) | 100.0% | 100.0% | 0.0% | covered |
| react-native | 7 (1c/6d) | 100.0% | 100.0% | 0.0% | covered |
| remix | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |
| roadrunner | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| rust-gui | 6 (1c/5d) | 100.0% | 100.0% | 0.0% | covered |
| slint | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| solid | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| spring-boot | 6 (1c/5d) | 100.0% | 100.0% | 0.0% | covered |
| sqlalchemy | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| sveltekit | 10 (1c/9d) | 100.0% | 100.0% | 0.0% | covered |
| swoole | 4 (1c/3d) | 100.0% | 100.0% | 0.0% | covered |
| tauri | 7 (2c/5d) | 100.0% | 100.0% | 0.0% | covered |
| trpc | 3 (1c/2d) | 100.0% | 100.0% | 0.0% | covered |
| vite | 3 (1c/2d) | 100.0% | 100.0% | 0.0% | covered |
| vue | 5 (1c/4d) | 100.0% | 100.0% | 0.0% | covered |

### Profiles (RISE / PM4 / NoCowboy / mobile / Rust GUI)

| profile | cases | precision | recall | FPSR | status |
| --- | ---: | ---: | ---: | ---: | --- |
| rise:reliable | 18 (9c/9d) | 100.0% | 100.0% | 0.0% | covered |
| rise:intuitive | 11 (6c/5d) | 100.0% | 100.0% | 0.0% | covered |
| rise:secure | 33 (14c/19d) | 86.4% | 100.0% | 13.6% | covered |
| rise:efficient | 5 (2c/3d) | 100.0% | 100.0% | 0.0% | covered |
| rise:kiss | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| rise:zero-bc | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| nocowboy:cli-tui | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| nocowboy:mcp | 4 (2c/2d) | 100.0% | 100.0% | 0.0% | covered |
| nocowboy:library | 4 (2c/2d) | 100.0% | 100.0% | 0.0% | covered |
| nocowboy:web-ui | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| nocowboy:indexing | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| nocowboy:telemetry | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| nocowboy:self-audit | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| harness:self-audit | 12 (6c/6d) | 100.0% | 100.0% | 0.0% | covered |
| profile:pm4 | 2 (1c/1d) | 100.0% | 100.0% | 0.0% | covered |
| profile:mobile | 21 (3c/18d) | 100.0% | 100.0% | 0.0% | covered |
| profile:rust-gui | 34 (8c/26d) | 100.0% | 100.0% | 0.0% | covered |

| profile gate | declared | run | failed | not run |
| --- | ---: | ---: | ---: | ---: |
| pm4 | 7 | 0 | 0 | 7 |
| nocowboy | 6 | 0 | 0 | 6 |

### Unchecked scopes (no corpus, never a pass)

None — every required domain, implemented StackPack and profile has a clean and a defect case.

Declared but unimplemented stack(s), not measurable by definition: `ansible`, `django`, `docker`, `effect`, `gpui`, `ktor`, `mcp-sdk`, `node`, `opentelemetry`, `relm4`, `sqlite-libsql`, `sqlx`, `symfony`, `traefik`, `tree-sitter`, `winit`.

### Skipped measurements

- pm4 native gates: 7 declared, 0 run, 7 not run (corpus cases that declare PM4 gates)
- nocowboy native gates: 6 declared, 0 run, 6 not run (NOCOWBOY_NATIVE_GATES (executed by the release path, not the corpus))

### Release blocking

None.

## Agent audit

Not run. This project-audit artifact contains scan findings only: the agent pass was opted out
(`--no-audit`) or did not run. Do not read it as a code audit; re-run without `--no-audit` to get
agent findings and requirement coverage.

## Dependency audit (supply chain)

- Inputs: **2148** dependency record(s) (direct 320), **139** unchecked
- Advisory snapshot: `2026.01.1` (bundled, 2026-01-15)
- Latest-version snapshot: `2026.01.1`
- Findings: **145** (critical 0, error 0, warning 145, info 0)
- Baseline: not configured

| severity | rule | CVE | package | evidence |
| --- | --- | --- | --- | --- |
| warning | `deps/outdated` | — | npm/node-fetch@2.7.0 | package: npm/node-fetch@2.7.0; latest: 3.3.2; outdated: major |
| warning | `deps/unused` | — | npm/@gitlab/gitlab-ai-provider@3.6.0 | package: npm/@gitlab/gitlab-ai-provider@3.6.0; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/@gitlab/opencode-gitlab-auth@1.3.3 | package: npm/@gitlab/opencode-gitlab-auth@1.3.3; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/@opentelemetry/sdk-trace-node@2.6.1 | package: npm/@opentelemetry/sdk-trace-node@2.6.1; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/cli-sound@1.1.3 | package: npm/cli-sound@1.1.3; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/opencode-gitlab-auth@2.0.1 | package: npm/opencode-gitlab-auth@2.0.1; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/opencode-poe-auth@0.0.1 | package: npm/opencode-poe-auth@0.0.1; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/motion-dom@12.34.3 | package: npm/motion-dom@12.34.3; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/motion-utils@12.29.2 | package: npm/motion-utils@12.29.2; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/virtua@catalog: | package: npm/virtua@catalog:; scope: runtime; no source file imports the package |
| warning | `deps/unused` | — | npm/@typescript/native-preview@catalog: | package: npm/@typescript/native-preview@catalog:; scope: runtime; no source file imports the package |
| warning | `deps/duplicate` | — | npm/@actions/http-client | package: npm/@actions/http-client; versions: 3.0.2, 4.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@ai-sdk/google | package: npm/@ai-sdk/google; versions: 3.0.63, 3.0.64; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@ai-sdk/openai | package: npm/@ai-sdk/openai; versions: 3.0.48, 3.0.53; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@ai-sdk/openai-compatible | package: npm/@ai-sdk/openai-compatible; versions: 2.0.37, 2.0.41, 2.0.48, 2.0.74; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@ai-sdk/provider | package: npm/@ai-sdk/provider; versions: 3.0.10, 3.0.15, 3.0.16, 3.0.8; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@ai-sdk/provider-utils | package: npm/@ai-sdk/provider-utils; versions: 4.0.21, 4.0.23, 4.0.27, 4.0.50, 4.0.51; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@aws-sdk/client-cognito-identity | package: npm/@aws-sdk/client-cognito-identity; versions: 3.1025.0, 3.993.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@aws-sdk/credential-provider-ini | package: npm/@aws-sdk/credential-provider-ini; versions: 3.972.31, 3.973.16; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@aws-sdk/credential-providers | package: npm/@aws-sdk/credential-providers; versions: 3.1025.0, 3.993.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@aws-sdk/nested-clients | package: npm/@aws-sdk/nested-clients; versions: 3.993.0, 3.997.45; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@aws-sdk/token-providers | package: npm/@aws-sdk/token-providers; versions: 3.1005.0, 3.1129.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@aws-sdk/util-endpoints | package: npm/@aws-sdk/util-endpoints; versions: 3.993.0, 3.996.44; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@azure/msal-common | package: npm/@azure/msal-common; versions: 16.13.0, 16.14.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@babel/helper-module-imports | package: npm/@babel/helper-module-imports; versions: 7.18.6, 7.29.7; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@isaacs/cliui | package: npm/@isaacs/cliui; versions: 8.0.2, 9.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@octokit/graphql | package: npm/@octokit/graphql; versions: 9.0.2, 9.0.5; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@octokit/openapi-types | package: npm/@octokit/openapi-types; versions: 26.0.0, 27.0.0, 29.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@octokit/plugin-paginate-rest | package: npm/@octokit/plugin-paginate-rest; versions: 13.2.1, 14.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@octokit/plugin-rest-endpoint-methods | package: npm/@octokit/plugin-rest-endpoint-methods; versions: 16.1.1, 17.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@octokit/types | package: npm/@octokit/types; versions: 15.0.2, 16.0.0, 18.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@shikijs/core | package: npm/@shikijs/core; versions: 3.20.0, 3.23.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@shikijs/types | package: npm/@shikijs/types; versions: 3.20.0, 3.23.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@smithy/util-buffer-from | package: npm/@smithy/util-buffer-from; versions: 2.2.0, 4.5.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@smithy/util-utf8 | package: npm/@smithy/util-utf8; versions: 2.3.0, 4.2.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@types/node | package: npm/@types/node; versions: 18.19.130, 22.20.5, 24.12.4; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/ajv | package: npm/ajv; versions: 6.15.0, 8.20.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/ansi-regex | package: npm/ansi-regex; versions: 5.0.1, 6.3.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/ansi-styles | package: npm/ansi-styles; versions: 4.3.0, 6.2.3; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/argparse | package: npm/argparse; versions: 1.0.10, 2.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/balanced-match | package: npm/balanced-match; versions: 1.0.2, 4.0.4; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/bl | package: npm/bl; versions: 4.1.0, 6.1.6; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/brace-expansion | package: npm/brace-expansion; versions: 1.1.21, 2.1.4, 5.0.9; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/buffer | package: npm/buffer; versions: 5.7.1, 6.0.3; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/chalk | package: npm/chalk; versions: 4.1.2, 5.6.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/chokidar | package: npm/chokidar; versions: 4.0.3, 5.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/chownr | package: npm/chownr; versions: 1.1.4, 3.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/commander | package: npm/commander; versions: 11.1.0, 12.1.0, 15.0.0, 7.2.0, 8.3.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/confbox | package: npm/confbox; versions: 0.2.4, 0.3.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/content-type | package: npm/content-type; versions: 1.0.5, 2.1.0, 3.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/cookie | package: npm/cookie; versions: 0.7.2, 1.1.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/cose-base | package: npm/cose-base; versions: 1.0.3, 2.2.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/d3-array | package: npm/d3-array; versions: 2.12.1, 3.2.4; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/d3-path | package: npm/d3-path; versions: 1.0.9, 3.1.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/d3-shape | package: npm/d3-shape; versions: 1.3.7, 3.2.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/detect-libc | package: npm/detect-libc; versions: 1.0.3, 2.0.2, 2.1.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/effect | package: npm/effect; versions: 4.0.0-beta.65, 4.0.0-beta.83; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/emoji-regex | package: npm/emoji-regex; versions: 10.6.0, 8.0.0, 9.2.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/entities | package: npm/entities; versions: 4.5.0, 6.0.1, 7.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/eslint-visitor-keys | package: npm/eslint-visitor-keys; versions: 3.4.3, 4.2.1, 5.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/fast-uri | package: npm/fast-uri; versions: 3.1.7, 4.1.4; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/find-up | package: npm/find-up; versions: 3.0.0, 5.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/gaxios | package: npm/gaxios; versions: 7.1.3, 7.3.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/glob | package: npm/glob; versions: 10.5.0, 11.1.0, 13.0.5, 13.0.6, 9.3.5; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/google-logging-utils | package: npm/google-logging-utils; versions: 1.1.3, 1.2.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/iconv-lite | package: npm/iconv-lite; versions: 0.6.3, 0.7.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/ignore | package: npm/ignore; versions: 5.3.2, 7.0.5; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/ini | package: npm/ini; versions: 1.3.8, 6.0.0, 7.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/internmap | package: npm/internmap; versions: 1.0.1, 2.0.3; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/ipaddr.js | package: npm/ipaddr.js; versions: 1.9.1, 2.5.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/isarray | package: npm/isarray; versions: 1.0.0, 2.0.5; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/isexe | package: npm/isexe; versions: 2.0.0, 4.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/jackspeak | package: npm/jackspeak; versions: 3.4.3, 4.2.3; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/js-tokens | package: npm/js-tokens; versions: 10.0.0, 4.0.0, 9.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/json-schema-traverse | package: npm/json-schema-traverse; versions: 0.4.1, 1.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/katex | package: npm/katex; versions: 0.16.27, 0.16.47; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/layout-base | package: npm/layout-base; versions: 1.0.2, 2.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/locate-path | package: npm/locate-path; versions: 3.0.0, 6.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/lru-cache | package: npm/lru-cache; versions: 10.4.3, 11.5.2, 5.1.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/marked | package: npm/marked; versions: 16.4.2, 17.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/mime-db | package: npm/mime-db; versions: 1.52.0, 1.54.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/mime-types | package: npm/mime-types; versions: 2.1.35, 3.0.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/minimatch | package: npm/minimatch; versions: 10.2.6, 3.1.5, 8.0.7, 9.0.9; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/minipass | package: npm/minipass; versions: 3.3.6, 4.2.8, 7.1.3; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/motion-dom | package: npm/motion-dom; versions: 12.34.3, 12.43.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/motion-utils | package: npm/motion-utils; versions: 12.29.2, 12.39.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/msgpackr | package: npm/msgpackr; versions: 1.12.1, 2.1.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/node-addon-api | package: npm/node-addon-api; versions: 7.1.1, 8.9.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/node-fetch | package: npm/node-fetch; versions: 2.7.0, 3.3.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/open | package: npm/open; versions: 10.1.2, 11.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/openai | package: npm/openai; versions: 4.104.0, 6.27.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/p-limit | package: npm/p-limit; versions: 2.3.0, 3.1.0, 7.3.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/p-locate | package: npm/p-locate; versions: 3.0.0, 5.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/path-exists | package: npm/path-exists; versions: 3.0.0, 4.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/path-key | package: npm/path-key; versions: 3.1.1, 4.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/path-scurry | package: npm/path-scurry; versions: 1.11.1, 2.0.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/picomatch | package: npm/picomatch; versions: 2.3.2, 4.0.7; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/prettier | package: npm/prettier; versions: 3.6.2, 3.9.6; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/process-warning | package: npm/process-warning; versions: 4.0.1, 5.1.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/readable-stream | package: npm/readable-stream; versions: 2.3.8, 3.6.2, 4.7.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/readdirp | package: npm/readdirp; versions: 4.1.2, 5.1.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/real-require | package: npm/real-require; versions: 0.2.0, 1.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/safe-buffer | package: npm/safe-buffer; versions: 5.1.2, 5.2.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/semver | package: npm/semver; versions: 6.3.1, 7.8.4, 7.8.5; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/sprintf-js | package: npm/sprintf-js; versions: 1.0.3, 1.1.3; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/string-width | package: npm/string-width; versions: 4.2.3, 5.1.2, 7.2.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/string_decoder | package: npm/string_decoder; versions: 1.1.1, 1.3.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/strip-ansi | package: npm/strip-ansi; versions: 6.0.1, 7.1.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/strip-json-comments | package: npm/strip-json-comments; versions: 2.0.1, 3.1.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/tinyexec | package: npm/tinyexec; versions: 0.3.2, 1.3.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/undici | package: npm/undici; versions: 6.28.1, 8.10.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/undici-types | package: npm/undici-types; versions: 5.26.5, 6.21.0, 7.16.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/uuid | package: npm/uuid; versions: 13.0.2, 14.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/web-streams-polyfill | package: npm/web-streams-polyfill; versions: 3.3.3, 4.0.0-beta.3; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/which | package: npm/which; versions: 2.0.2, 6.0.1; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/why-is-node-running | package: npm/why-is-node-running; versions: 2.3.0, 3.2.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/wrap-ansi | package: npm/wrap-ansi; versions: 7.0.0, 8.1.0, 9.0.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/yallist | package: npm/yallist; versions: 3.1.1, 4.0.0, 5.0.0; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/yocto-queue | package: npm/yocto-queue; versions: 0.1.0, 1.2.2; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/zod | package: npm/zod; versions: 3.25.76, 4.1.8; paths: bun.lock |
| warning | `deps/duplicate` | — | npm/@tybys/wasm-util | package: npm/@tybys/wasm-util; versions: 0.10.3, 0.9.0; paths: bun.lock |
| warning | `deps/duplicate` | — | cargo/bitflags | package: cargo/bitflags; versions: 1.3.2, 2.13.0; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/getrandom | package: cargo/getrandom; versions: 0.2.17, 0.3.4; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/hashbrown | package: cargo/hashbrown; versions: 0.14.5, 0.17.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/mio | package: cargo/mio; versions: 0.8.11, 1.2.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/rand | package: cargo/rand; versions: 0.8.6, 0.9.4; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/rand_chacha | package: cargo/rand_chacha; versions: 0.3.1, 0.9.0; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/rand_core | package: cargo/rand_core; versions: 0.6.4, 0.9.5; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/thiserror | package: cargo/thiserror; versions: 1.0.69, 2.0.18; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/thiserror-impl | package: cargo/thiserror-impl; versions: 1.0.69, 2.0.18; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows-sys | package: cargo/windows-sys; versions: 0.48.0, 0.52.0, 0.60.2, 0.61.2; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows-targets | package: cargo/windows-targets; versions: 0.48.5, 0.52.6, 0.53.5; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_aarch64_gnullvm | package: cargo/windows_aarch64_gnullvm; versions: 0.48.5, 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_aarch64_msvc | package: cargo/windows_aarch64_msvc; versions: 0.48.5, 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_i686_gnu | package: cargo/windows_i686_gnu; versions: 0.48.5, 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_i686_gnullvm | package: cargo/windows_i686_gnullvm; versions: 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_i686_msvc | package: cargo/windows_i686_msvc; versions: 0.48.5, 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_x86_64_gnu | package: cargo/windows_x86_64_gnu; versions: 0.48.5, 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_x86_64_gnullvm | package: cargo/windows_x86_64_gnullvm; versions: 0.48.5, 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/duplicate` | — | cargo/windows_x86_64_msvc | package: cargo/windows_x86_64_msvc; versions: 0.48.5, 0.52.6, 0.53.1; paths: packaging/nocowboy-daemon/Cargo.lock |
| warning | `deps/unpinned-image` | — | — | image: alpine; tag: missing or latest |
| warning | `deps/unpinned-image` | — | — | image: base; tag: missing or latest |
| warning | `deps/unpinned-image` | — | — | image: build-${TARGETARCH}; tag: missing or latest |
| warning | `deps/unpinned-action` | — | — | uses: actions/checkout@v4; ref: v4 |
| warning | `deps/unpinned-action` | — | — | uses: oven-sh/setup-bun@v2; ref: v2 |

### Unchecked dependency inputs

- `package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/plugin@workspace:*
- `package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/sdk@workspace:*
- `package.json` (npm-manifest): unresolved-manifest-range — @opentui/core@catalog:
- `package.json` (npm-manifest): unresolved-manifest-range — @opentui/solid@catalog:
- `package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/bun@catalog:
- `package.json` (npm-manifest): unresolved-manifest-range — @types/bun@catalog:
- `package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `package.json` (npm-manifest): unresolved-manifest-range — husky@^9.1.7
- `package.json` (npm-manifest): unresolved-manifest-range — semver@^7.6.0
- `package.json` (npm-manifest): unresolved-manifest-range — solid-js@catalog:
- `package.json` (npm-manifest): unresolved-manifest-range — typescript@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — @solidjs/router@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/bun@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — @types/bun@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — solid-js@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — typescript@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — vite-plugin-solid@catalog:
- `packages/app/package.json` (npm-manifest): unresolved-manifest-range — vite@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — @effect/opentelemetry@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — @effect/platform-node@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/gateway@workspace:*
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/bun@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — @types/bun@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — @types/cross-spawn@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — cross-spawn@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — effect@catalog:
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — semver@^7.6.3
- `packages/core/package.json` (npm-manifest): unresolved-manifest-range — zod@catalog:
- `packages/llm/package.json` (npm-manifest): unresolved-manifest-range — @effect/platform-node@catalog:
- `packages/llm/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/bun@catalog:
- `packages/llm/package.json` (npm-manifest): unresolved-manifest-range — @types/bun@catalog:
- `packages/llm/package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `packages/llm/package.json` (npm-manifest): unresolved-manifest-range — effect@catalog:
- `packages/nocowboy-engine-adapter/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/runtime@workspace:*
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/gateway@workspace:*
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/plugin@workspace:*
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/node22@catalog:
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — @types/node@catalog:
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — effect@catalog:
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — hono-openapi@catalog:
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — hono@catalog:
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — typescript@catalog:
- `packages/nocowboy-indexing/package.json` (npm-manifest): unresolved-manifest-range — zod@catalog:
- `packages/nocowboy-runtime/package.json` (npm-manifest): unresolved-manifest-range — effect@catalog:
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — @eslint/js@^9.0.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — @modelcontextprotocol/sdk@^1.15.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — @types/better-sqlite3@^7.6.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — @types/node@^22.0.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — @vitest/coverage-v8@^3.0.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — better-sqlite3@^12.11.1
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — commander@^12.0.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — eslint@^9.0.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — execa@^8.0.1
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — prettier@^3.0.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — tsx@^4.20.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — typescript-eslint@^8.0.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — typescript@^5.7.0
- `packages/nutausik/package.json` (npm-manifest): unresolved-manifest-range — vitest@^3.0.0
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @effect/opentelemetry@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @effect/platform-node@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @lydell/node-pty@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/core@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/engine-adapter@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/gateway@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/indexing@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/nutausik@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/plugin@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/runtime@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/sdk@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/telemetry@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/ui@workspace:*
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @octokit/rest@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @opentui/core@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @opentui/keymap@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @opentui/solid@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/bun@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @types/bun@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @types/cross-spawn@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @types/node@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @types/semver@^7.5.8
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — ai@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — cross-spawn@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — diff@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — drizzle-kit@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — drizzle-orm@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — effect@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — opentui-spinner@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — remeda@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — semver@^7.6.3
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — solid-js@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — tree-sitter-wasms@^0.1.12
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — typescript@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — ulid@catalog:
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — xlsx@https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz
- `packages/opencode/package.json` (npm-manifest): unresolved-manifest-range — zod@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/sdk@workspace:*
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — @opentui/core@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — @opentui/keymap@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — @opentui/solid@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/node22@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — @types/node@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — effect@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — typescript@catalog:
- `packages/plugin/package.json` (npm-manifest): unresolved-manifest-range — zod@catalog:
- `packages/sdk/js/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/node22@catalog:
- `packages/sdk/js/package.json` (npm-manifest): unresolved-manifest-range — @types/cross-spawn@catalog:
- `packages/sdk/js/package.json` (npm-manifest): unresolved-manifest-range — @types/node@catalog:
- `packages/sdk/js/package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `packages/sdk/js/package.json` (npm-manifest): unresolved-manifest-range — cross-spawn@catalog:
- `packages/sdk/js/package.json` (npm-manifest): unresolved-manifest-range — prettier@^3.4.0
- `packages/sdk/js/package.json` (npm-manifest): unresolved-manifest-range — typescript@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @kobalte/core@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/core@workspace:*
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @nocowboy/sdk@workspace:*
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @pierre/diffs@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @solidjs/meta@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @solidjs/router@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @tailwindcss/vite@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @tsconfig/node22@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @types/bun@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — @typescript/native-preview@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — diff@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — fuzzysort@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — marked@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — remeda@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — remend@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — shiki@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — solid-js@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — solid-list@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — tailwindcss@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — typescript@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — virtua@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — vite-plugin-solid@catalog:
- `packages/ui/package.json` (npm-manifest): unresolved-manifest-range — vite@catalog:
- `script/upstream/package.json` (npm-manifest): unresolved-manifest-range — ts-morph@^24.0.0

SBOM: 1720 component(s), CycloneDX 1.5.

## Findings by language

| language | findings |
| --- | ---: |
| any | 1279 |
| css | 518 |
| dependency | 145 |
| json | 11 |
| markdown | 337 |
| sql | 31 |
| typescript | 71 |
| yaml | 1 |

## Findings by rule

| rule | findings | confirmed |
| --- | ---: | ---: |
| `graph/dead-exports` | 723 | 0 |
| `asset/markdown-stale-reference` | 315 | 0 |
| `asset/css-magic-spacing` | 303 | 0 |
| `graph/self-reexport` | 202 | 0 |
| `graph/unreachable-symbols` | 168 | 0 |
| `deps/duplicate` | 129 | 129 |
| `api/rest-error-shape` | 84 | 0 |
| `asset/css-unused-selector` | 59 | 0 |
| `language/typescript/ts-hardcoded-secret` | 58 | 58 |
| `asset/css-hardcoded-color` | 55 | 0 |
| `asset/css-undefined-token` | 50 | 0 |
| `rise/cli-escape-injection` | 35 | 0 |
| `api/rest-missing-pagination` | 34 | 0 |
| `asset/css-z-index` | 26 | 0 |
| `asset/markdown-broken-link` | 22 | 0 |
| `asset/css-important` | 20 | 0 |
| `db/migration-without-transaction` | 14 | 0 |
| `graph/import-cycles` | 14 | 14 |
| `asset/json-secret` | 10 | 0 |
| `deps/unused` | 10 | 10 |
| `language/typescript/ts-unsafe-html-sink` | 7 | 7 |
| `nocowboy/effect-string-failure` | 7 | 0 |
| `asset/sql-missing-index` | 6 | 0 |
| `asset/css-unused-token` | 5 | 0 |
| `asset/sql-destructive-statement` | 4 | 0 |
| `db/destructive-migration` | 4 | 0 |
| `api/grpc-missing-deadline` | 3 | 0 |
| `db/missing-index` | 3 | 0 |
| `db/n-plus-one` | 3 | 0 |
| `deps/unpinned-image` | 3 | 3 |
| `graph/layer-violations` | 3 | 3 |
| `api/grpc-missing-retry` | 2 | 0 |
| `deps/unpinned-action` | 2 | 2 |
| `language/typescript/ts-suppress-type-checking` | 2 | 2 |
| `api/mass-assignment` | 1 | 0 |
| `api/openapi-missing-schema` | 1 | 0 |
| `api/websocket-unauthenticated` | 1 | 0 |
| `asset/ci-permissions` | 1 | 0 |
| `asset/json-duplicate-key` | 1 | 0 |
| `deps/outdated` | 1 | 1 |
| `language/typescript/ts-dynamic-eval` | 1 | 1 |
| `nocowboy/otel-batch-processor-unbounded` | 1 | 0 |

## Findings by domain

| domain | findings | confirmed |
| --- | ---: | ---: |
| `graph` | 1110 | 17 |
| `asset` | 877 | 0 |
| `deps` | 145 | 145 |
| `api` | 126 | 0 |
| `language` | 68 | 68 |
| `rise` | 35 | 0 |
| `db` | 24 | 0 |
| `nocowboy` | 8 | 0 |

## Code quality

5569 finding(s) across 7 categories; 0 unchecked language(s).

| category | checks | corpus | findings | confirmed | gate |
| --- | ---: | ---: | ---: | ---: | --- |
| `structure` | 6 | 2 | 1752 | 1752 | advisory |
| `reliability` | 7 | 3 | 578 | 578 | blocking |
| `types` | 2 | 2 | 2584 | 2584 | advisory |
| `tests` | 3 | 2 | 134 | 134 | blocking |
| `documentation` | 3 | 2 | 48 | 48 | advisory |
| `cleanliness` | 3 | 2 | 473 | 473 | advisory |
| `language` | 4 | 4 | 0 | 0 | blocking |

Unchecked languages: none

## DevOps

devops: 2 tool(s) detected, 2 checked, 0 unchecked, 2 file(s), 8 finding(s)

tools:
  ansible [empty] 0 file(s), 0 finding(s)
  caddy [empty] 0 file(s), 0 finding(s)
  cloudflare [empty] 0 file(s), 0 finding(s)
  docker [checked] 1 file(s), 4 finding(s)
  envoy [empty] 0 file(s), 0 finding(s)
  github-actions [checked] 1 file(s), 4 finding(s)
  haproxy [empty] 0 file(s), 0 finding(s)
  kubernetes [empty] 0 file(s), 0 finding(s)
  mysql [empty] 0 file(s), 0 finding(s)
  nginx [empty] 0 file(s), 0 finding(s)
  otel [empty] 0 file(s), 0 finding(s)
  postgres [empty] 0 file(s), 0 finding(s)
  prometheus [empty] 0 file(s), 0 finding(s)
  redis [empty] 0 file(s), 0 finding(s)
  s3 [empty] 0 file(s), 0 finding(s)
  sops [empty] 0 file(s), 0 finding(s)
  systemd [empty] 0 file(s), 0 finding(s)
  terraform [empty] 0 file(s), 0 finding(s)
  topology [empty] 0 file(s), 0 finding(s)
  traefik [empty] 0 file(s), 0 finding(s)
  vault [empty] 0 file(s), 0 finding(s)

validators:
  docker: not-installed — deterministic config check applied (validator hadolint)
  ci: not-installed — deterministic config check applied (validator actionlint)

findings (8):
  [ci]
    .github/workflows/audit-merge-gate.yml:35  WARNING  hypothesis
      rule: infra/devops/ci/unpinned-action@1.0.0 (deterministic)
      message: action actions/checkout@v4 is pinned to a mutable ref
      evidence:
        - .github/workflows/audit-merge-gate.yml:35 — uses: actions/checkout@v4
        - config check: devops/ci/unpinned-action (deterministic read of .github/workflows/audit-merge-gate.yml)
        - revision: v4
        - pin the action to a 40-character commit SHA
        - .github/workflows/audit-merge-gate.yml:62 — uses: actions/checkout@v4
        - .github/workflows/audit-merge-gate.yml:77 — uses: actions/checkout@v4
        - .github/workflows/audit-merge-gate.yml:103 — uses: actions/checkout@v4
        - .github/workflows/audit-merge-gate.yml:162 — uses: actions/checkout@v4
      repro: nocowboy audit devops
    .github/workflows/audit-merge-gate.yml:39  WARNING  hypothesis
      rule: infra/devops/ci/unpinned-action@1.0.0 (deterministic)
      message: action oven-sh/setup-bun@v2 is pinned to a mutable ref
      evidence:
        - .github/workflows/audit-merge-gate.yml:39 — uses: oven-sh/setup-bun@v2
        - config check: devops/ci/unpinned-action (deterministic read of .github/workflows/audit-merge-gate.yml)
        - revision: v2
        - pin the action to a 40-character commit SHA
        - .github/workflows/audit-merge-gate.yml:65 — uses: oven-sh/setup-bun@v2
        - .github/workflows/audit-merge-gate.yml:78 — uses: oven-sh/setup-bun@v2
        - .github/workflows/audit-merge-gate.yml:104 — uses: oven-sh/setup-bun@v2
        - .github/workflows/audit-merge-gate.yml:163 — uses: oven-sh/setup-bun@v2
      repro: nocowboy audit devops
    .github/workflows/audit-merge-gate.yml:1  WARNING  hypothesis
      rule: infra/devops/ci/broad-permissions@1.0.0 (deterministic)
      message: the workflow declares no permissions block
      evidence:
        - .github/workflows/audit-merge-gate.yml:1 — GitHub Actions grants the default token scope
        - config check: devops/ci/broad-permissions (deterministic read of .github/workflows/audit-merge-gate.yml)
        - declare the least-privilege permissions explicitly
      repro: nocowboy audit devops
    .github/workflows/audit-merge-gate.yml:1  INFO  hypothesis
      rule: infra/devops/ci/missing-timeout@1.0.0 (deterministic)
      message: a workflow job has no timeout
      evidence:
        - .github/workflows/audit-merge-gate.yml:1 — no timeout-minutes
        - config check: devops/ci/missing-timeout (deterministic read of .github/workflows/audit-merge-gate.yml)
        - a hung job holds a runner until the platform limit
      repro: nocowboy audit devops
  [docker]
    packages/opencode/Dockerfile:1  WARNING  hypothesis
      rule: infra/devops/docker/latest-tag@1.0.0 (deterministic)
      message: base image alpine has no version tag
      evidence:
        - packages/opencode/Dockerfile:1 — base image: alpine
        - config check: devops/docker/latest-tag (deterministic read of packages/opencode/Dockerfile)
        - tag: missing
        - pin the image with a version tag or an @sha256 digest
      repro: nocowboy audit devops
    packages/opencode/Dockerfile:1  WARNING  hypothesis
      rule: infra/devops/docker/root-user@1.0.0 (deterministic)
      message: the image runs as root: no USER instruction
      evidence:
        - packages/opencode/Dockerfile:1 — no USER instruction in the Dockerfile
        - config check: devops/docker/root-user (deterministic read of packages/opencode/Dockerfile)
        - create an unprivileged user and switch with USER
      repro: nocowboy audit devops
    packages/opencode/Dockerfile:1  INFO  hypothesis
      rule: infra/devops/docker/missing-healthcheck@1.0.0 (deterministic)
      message: the image declares no HEALTHCHECK
      evidence:
        - packages/opencode/Dockerfile:1 — no HEALTHCHECK instruction
        - config check: devops/docker/missing-healthcheck (deterministic read of packages/opencode/Dockerfile)
        - a healthcheck lets the runtime restart a wedged container
      repro: nocowboy audit devops
    packages/opencode/Dockerfile:1  INFO  hypothesis
      rule: infra/devops/docker/missing-dockerignore@1.0.0 (deterministic)
      message: a Dockerfile has no sibling .dockerignore
      evidence:
        - packages/opencode/Dockerfile:1 — no .dockerignore in the build context
        - config check: devops/docker/missing-dockerignore (deterministic read of packages/opencode/Dockerfile)
        - the whole context, including .git and .env, is sent to the daemon
      repro: nocowboy audit devops

attestation required (manual, not auto-checked):
  backup-restore: backup and restore drill, verified restore point (attestation)
  secret-rotation: secret rotation and access review (attestation)
  dr-failover: disaster-recovery failover exercised (attestation)

eligible (clean-fixture FP=0 in the adapter corpora, not promoted to the merge gate): devops/docker/latest-tag, devops/docker/root-user, devops/docker/secret-in-build, devops/docker/privileged-container, devops/docker/host-network, devops/docker/exposed-service-port, devops/docker/docker-socket-mount, devops/kubernetes/latest-tag, devops/kubernetes/privileged-container, devops/kubernetes/run-as-root, devops/kubernetes/missing-resources, devops/kubernetes/secret-in-env, devops/kubernetes/hostpath-volume, devops/kubernetes/cluster-admin-binding, devops/kubernetes/wildcard-rbac, devops/nginx/missing-tls, devops/nginx/missing-tls-redirect, devops/nginx/exposed-admin, devops/nginx/deprecated-tls, devops/traefik/insecure-dashboard, devops/traefik/dashboard-exposed, devops/traefik/missing-tls-redirect, devops/traefik/weak-tls, devops/traefik/insecure-skip-verify, devops/ci/unpinned-action, devops/ci/broad-permissions, devops/ci/pull-request-target, devops/ci/script-injection, devops/ci/plaintext-secret, devops/caddy/plain-http, devops/caddy/exposed-admin, devops/envoy/admin-exposed, devops/haproxy/missing-tls, devops/haproxy/exposed-stats, devops/haproxy/plaintext-secret, devops/terraform/public-resource, devops/terraform/wildcard-iam, devops/terraform/plaintext-secret, devops/ansible/plaintext-secret, devops/ansible/tls-verify-disabled, devops/postgres/trust-auth, devops/postgres/ssl-disabled, devops/mysql/allow-empty-password, devops/redis/no-auth, devops/redis/protected-mode-off, devops/prometheus/literal-secret, devops/otel/insecure-exporter, devops/otel/literal-secret, devops/vault/tls-disabled, devops/vault/public-listener, devops/sops/plaintext-secret, devops/cloudflare/plaintext-secret, devops/s3/public-bucket, devops/s3/public-policy, devops/s3/plaintext-secret

## Performance

performance: 0 metric(s) from 0 artifact(s), 0 budget(s), 0 breach(es), 0 regression(s), 1 row(s) checked, 22 unchecked, 0 finding(s)

budgets: none (no measurement artifact was found)

trend: not computed (no baseline artifact; record one at perf/baseline.json)

coverage:
  frontend.cwv [unchecked] 0 file(s), 0 finding(s) (no Core Web Vitals artifact (Lighthouse JSON or a nocowboy.perf.report))
  frontend.bundle [unchecked] 0 file(s), 0 finding(s) (no build-stats artifact (initial and largest chunk sizes))
  frontend.render [unchecked] 0 file(s), 0 finding(s) (no runtime render artifact (SSR/ISR/CSR mode and hydration time))
  frontend.assets [checked] 66 file(s), 0 finding(s)
  api.latency [unchecked] 0 file(s), 0 finding(s) (no load-test artifact (k6 summary, autocannon result or a nocowboy.perf.report))
  api.throughput [unchecked] 0 file(s), 0 finding(s) (no load-test artifact (k6 summary, autocannon result or a nocowboy.perf.report))
  api.query-count [unchecked] 0 file(s), 0 finding(s) (no request-trace artifact (query count per request))
  api.n-plus-one [unchecked] 0 file(s), 0 finding(s) (no database-domain findings supplied; run the db domain in the same audit)
  db.slow-queries [unchecked] 0 file(s), 0 finding(s) (no database statistics artifact (per-query mean time))
  db.indexes [unchecked] 0 file(s), 0 finding(s) (no database-domain findings supplied; run the db domain in the same audit)
  db.full-scans [unchecked] 0 file(s), 0 finding(s) (no database statistics artifact (per-table sequential scans))
  db.locks [unchecked] 0 file(s), 0 finding(s) (no database statistics artifact (per-table lock waits))
  db.table-size [unchecked] 0 file(s), 0 finding(s) (no database statistics artifact (per-table size))
  db.pool [unchecked] 0 file(s), 0 finding(s) (no pool-metrics artifact (utilisation ratio))
  memory.heap [unchecked] 0 file(s), 0 finding(s) (no memory artifact (peak heap))
  memory.leaks [unchecked] 0 file(s), 0 finding(s) (no soak-test artifact (heap growth per hour))
  startup.cold [unchecked] 0 file(s), 0 finding(s) (no startup artifact (cold and warm start time))
  startup.jobs [unchecked] 0 file(s), 0 finding(s) (no queue-metrics artifact (queue depth))
  resources.cpu [unchecked] 0 file(s), 0 finding(s) (no resource artifact (CPU utilisation))
  resources.io [unchecked] 0 file(s), 0 finding(s) (no resource artifact (I/O wait and egress per request))
  resources.cache [unchecked] 0 file(s), 0 finding(s) (no cache-metrics artifact (hit rate))
  budgets [unchecked] 0 file(s), 0 finding(s) (no metric was measured, so no budget could be evaluated)
  trend [unchecked] 0 file(s), 0 finding(s) (no nocowboy.perf.baseline artifact (perf/baseline.json))

unchecked (detected, no adapter):
  build-stats (2 file(s)): bundle size and code splitting need a build-stats artifact; none was measured
    e.g. packages/app/vite.config.ts, packages/ui/vite.config.ts

attestation required (manual, not auto-checked):
  field-cwv: field Core Web Vitals from real users (CrUX/RUM), not a lab run (attestation)
  production-load: load test at production traffic and data volume (attestation)
  device-matrix: measurement on the slowest supported device and network (attestation)

findings (0):
  none

reused from other domains: none

blocking: none (measurements are environment-dependent and the static rules are hypothesis; no performance rule gates a merge)
## NoCowboy profile

- Detected: yes — `bun.lock`, `nocowboy.json`, `packages/nutausik`, `packages/opencode`, `packages/ui`, `turbo.json`
- Artifacts: 6 (6 checked, 0 empty, 0 unchecked)
- Native gates: 0 passed, 0 failed, 22 unchecked
- Findings: 19

| artifact | packages | checks | files | findings | status |
| --- | --- | ---: | ---: | ---: | --- |
| `cli-tui` | `packages/opencode` | 5 | 1530 | 18 | checked |
| `mcp-service` | `packages/nutausik` | 6 | 45 | 0 | checked |
| `library-sdk` | `packages/plugin`, `packages/sdk` | 3 | 55 | 0 | checked |
| `web-ui` | `packages/app`, `packages/ui` | 4 | 271 | 0 | checked |
| `indexing` | `packages/nocowboy-indexing`, `packages/indexing` | 1 | 88 | 0 | checked |
| `telemetry` | `packages/nocowboy-telemetry`, `packages/telemetry` | 2 | 7 | 0 | checked |

| convention | source | checks |
| --- | --- | --- |
| `bun-typescript` | reused | `language/typescript/*`, `quality-ratchet/as-any`, `quality-ratchet/non-null-assertion`, `rise/undeclared-dependency` |
| `solid-reactivity` | new | `nocowboy/solid-props-destructure` |
| `effect-contracts` | reused + new | `nocowboy/effect-string-failure`, `quality-ratchet/floating-promise`, `quality-ratchet/unawaited-async-call` |
| `mcp-tools` | reused | `rise/mcp-tool-without-schema`, `contract/tool-permission` |
| `sqlite` | reused | `db/migration-without-transaction`, `db/missing-index`, `db/destructive-migration` |
| `indexing` | new | `nocowboy/tree-sitter-parser-per-file` |
| `observability` | new | `nocowboy/otel-pii-attribute`, `nocowboy/otel-batch-processor-unbounded` |
| `cli-tui` | reused | `rise/cli-escape-injection`, `rise/cli-secret-in-log`, `rise/cli-secret-in-argv` |

Native gates:

| gate | command | status | exit |
| --- | --- | --- | ---: |
| `typecheck` | `bun turbo typecheck` | unchecked | — |
| `quality-ratchet` | `bun run scripts/quality-ratchet.ts` | unchecked | — |
| `audit-ci` | `bun run scripts/audit-ci.ts` | unchecked | — |
| `verify-roadmap` | `bun run scripts/verify-roadmap.ts --all` | unchecked | — |
| `docs-check` | `bun run docs:check` | unchecked | — |
| `perf-check` | `bun run perf:check` | unchecked | — |
| `test:packages/app` | `bun run test` | unchecked | — |
| `test:packages/core` | `bun run test` | unchecked | — |
| `test:packages/http-recorder` | `bun run test` | unchecked | — |
| `test:packages/llm` | `bun run test` | unchecked | — |
| `test:packages/nocowboy-cli` | `bun run test` | unchecked | — |
| `test:packages/nocowboy-engine-adapter` | `bun run test` | unchecked | — |
| `test:packages/nocowboy-gateway` | `bun run test` | unchecked | — |
| `test:packages/nocowboy-indexing` | `bun run test` | unchecked | — |
| `test:packages/nocowboy-runtime` | `bun run test` | unchecked | — |
| `test:packages/nocowboy-telemetry` | `bun run test` | unchecked | — |
| `test:packages/nutausik` | `bun run test` | unchecked | — |
| `test:packages/opencode` | `bun run test` | unchecked | — |
| `test:packages/plugin` | `bun run test` | unchecked | — |
| `test:packages/sdk/js` | `bun run test` | unchecked | — |
| `test:packages/ui` | `bun run test` | unchecked | — |
| `test:packages/wol-agent` | `bun run test` | unchecked | — |

Gates not checked:
- `typecheck`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `quality-ratchet`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `audit-ci`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `verify-roadmap`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `docs-check`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `perf-check`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/app`: no test script in packages/app/package.json
- `test:packages/core`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/http-recorder`: no test script in packages/http-recorder/package.json
- `test:packages/llm`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/nocowboy-cli`: no test script in packages/nocowboy-cli/package.json
- `test:packages/nocowboy-engine-adapter`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/nocowboy-gateway`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/nocowboy-indexing`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/nocowboy-runtime`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/nocowboy-telemetry`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/nutausik`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/opencode`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/plugin`: no test script in packages/plugin/package.json
- `test:packages/sdk/js`: no test script in packages/sdk/js/package.json
- `test:packages/ui`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly
- `test:packages/wol-agent`: native gates were skipped for this run; regenerate with native gates enabled and run the gate directly

Checks not executed:
- `mcp-service`: `db/migration-without-transaction`, `db/missing-index`, `db/destructive-migration`

Gate outcomes are the commands' own exit codes for this run; a gate that is missing, unavailable or over budget is printed `unchecked`, never as a pass.

Findings (19):
  packages/opencode/src/cli/cmd/agent.ts:66  WARNING  hypothesis
    rule: any/nocowboy/effect-string-failure@1.0.0 (deterministic)
    message: Effect fails with a string literal instead of a typed error
    evidence:
      - packages/opencode/src/cli/cmd/agent.ts:66 if (!maybeCtx) return yield* Effect.die("InstanceRef not provided")
      - a typed tagged error keeps the failure channel inspectable with catchTag
    repro: nocowboy audit full
  packages/opencode/src/cli/cmd/github.ts:199  WARNING  hypothesis
    rule: any/nocowboy/effect-string-failure@1.0.0 (deterministic)
    message: Effect fails with a string literal instead of a typed error
    evidence:
      - packages/opencode/src/cli/cmd/github.ts:199 if (!maybeCtx) return yield* Effect.die("InstanceRef not provided")
      - a typed tagged error keeps the failure channel inspectable with catchTag
    repro: nocowboy audit full
  packages/opencode/src/cli/cmd/github.ts:439  WARNING  hypothesis
    rule: any/nocowboy/effect-string-failure@1.0.0 (deterministic)
    message: Effect fails with a string literal instead of a typed error
    evidence:
      - packages/opencode/src/cli/cmd/github.ts:439 if (!ctx) return yield* Effect.die("InstanceRef not provided")
      - a typed tagged error keeps the failure channel inspectable with catchTag
    repro: nocowboy audit full
  packages/opencode/src/cli/cmd/import.ts:141  WARNING  hypothesis
    rule: any/nocowboy/effect-string-failure@1.0.0 (deterministic)
    message: Effect fails with a string literal instead of a typed error
    evidence:
      - packages/opencode/src/cli/cmd/import.ts:141 if (!ctx) return yield* Effect.die("InstanceRef not provided")
      - a typed tagged error keeps the failure channel inspectable with catchTag
    repro: nocowboy audit full
  packages/opencode/src/cli/cmd/mcp.ts:515  WARNING  hypothesis
    rule: any/nocowboy/effect-string-failure@1.0.0 (deterministic)
    message: Effect fails with a string literal instead of a typed error
    evidence:
      - packages/opencode/src/cli/cmd/mcp.ts:515 if (!maybeCtx) return yield* Effect.die("InstanceRef not provided")
      - a typed tagged error keeps the failure channel inspectable with catchTag
    repro: nocowboy audit full
  packages/opencode/src/cli/cmd/mcp.ts:1035  WARNING  hypothesis
    rule: any/nocowboy/effect-string-failure@1.0.0 (deterministic)
    message: Effect fails with a string literal instead of a typed error
    evidence:
      - packages/opencode/src/cli/cmd/mcp.ts:1035 if (!maybeCtx) return yield* Effect.die("InstanceRef not provided")
      - a typed tagged error keeps the failure channel inspectable with catchTag
    repro: nocowboy audit full
  packages/opencode/src/pty/ticket.ts:38  WARNING  hypothesis
    rule: any/nocowboy/effect-string-failure@1.0.0 (deterministic)
    message: Effect fails with a string literal instead of a typed error
    evidence:
      - packages/opencode/src/pty/ticket.ts:38 const noLookup = () => Effect.die("PtyTicket cache must be used via set/invalidateWhen, never get")
      - a typed tagged error keeps the failure channel inspectable with catchTag
    repro: nocowboy audit full
  packages/core/src/effect/observability.ts:89  WARNING  hypothesis
    rule: any/nocowboy/otel-batch-processor-unbounded@1.0.0 (deterministic)
    message: a BatchSpanProcessor has no queue, batch or export bound
    evidence:
      - packages/core/src/effect/observability.ts:89 BatchSpanProcessor constructed without maxQueueSize/maxExportBatchSize/exportTimeoutMillis
      - an unbounded span queue grows with the longest burst and retains spans indefinitely
    repro: nocowboy audit full
  packages/opencode/script/build.ts:490  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/script/build.ts:490 interpolates err instanceof Error ? err.message : String(err)
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/script/build.ts:511  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/script/build.ts:511 interpolates err instanceof Error ? err.message : String(err)
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/script/nocowboy/models-snapshot.ts:75  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/script/nocowboy/models-snapshot.ts:75 interpolates err instanceof Error ? err.message : String(err)
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/cli/cmd/github.ts:1387  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/cli/cmd/github.ts:1387 interpolates e.message
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/cli/cmd/roadmap.ts:508  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/cli/cmd/roadmap.ts:508 interpolates error instanceof Error ? error.message : String(error)
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/cli/cmd/stats.ts:393  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/cli/cmd/stats.ts:393 interpolates content
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/cli/cmd/tui/plugin/runtime.ts:138  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/cli/cmd/tui/plugin/runtime.ts:138 interpolates message
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/cli/cmd/tui/plugin/runtime.ts:150  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/cli/cmd/tui/plugin/runtime.ts:150 interpolates message
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/nocowboy/cli/cmd/console.ts:45  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/console.ts:45 interpolates err instanceof Error ? err.message : String(err)
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/nocowboy/cli/cmd/schedule.ts:17  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/schedule.ts:17 interpolates message
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise
  packages/opencode/src/nocowboy/harness/launcher.ts:305  ERROR  hypothesis
    rule: any/rise/cli-escape-injection@1.0.0 (deterministic)
    message: untrusted output is written to the terminal without escaping
    evidence:
      - packages/opencode/src/nocowboy/harness/launcher.ts:305 interpolates error instanceof Error ? error.message : String(error)
      - terminal escape sequences in untrusted output can rewrite the screen or the clipboard
    repro: nocowboy audit rise

## Stack packs

stacks: 15 checked, 0 empty, 0 unchecked.

| pack | language | frameworks | priority | package | rules | files | findings | status | evidence |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |
| `bun` | typescript | bun | P0 | `.` | 2 | 3465 | 0 | checked | config file bunfig.toml; package.json declares @types/bun |
| `solid` | typescript | solid-js | P0 | `.` | 3 | 3464 | 0 | checked | package.json declares solid-js |
| `bun` | typescript | bun | P0 | `packages/app` | 2 | 38 | 0 | checked | packages/app/package.json declares @types/bun |
| `solid` | typescript | solid-js | P0 | `packages/app` | 3 | 38 | 0 | checked | packages/app/package.json declares solid-js |
| `vite` | typescript | vite | P1 | `packages/app` | 2 | 38 | 0 | checked | config file packages/app/vite.config.ts; packages/app/package.json declares vite |
| `bun` | typescript | bun | P0 | `packages/core` | 2 | 169 | 0 | checked | packages/core/package.json declares @types/bun |
| `bun` | typescript | bun | P0 | `packages/llm` | 2 | 98 | 0 | checked | packages/llm/package.json declares @types/bun |
| `hono` | typescript | hono | P0 | `packages/nocowboy-indexing` | 3 | 121 | 0 | checked | packages/nocowboy-indexing/package.json declares hono |
| `bun` | typescript | bun | P0 | `packages/opencode` | 2 | 2404 | 0 | checked | config file packages/opencode/bunfig.toml; packages/opencode/package.json declares @types/bun |
| `drizzle` | typescript | drizzle-orm | P0 | `packages/opencode` | 3 | 2403 | 0 | checked | config file packages/opencode/drizzle.config.ts; packages/opencode/package.json declares drizzle-orm |
| `solid` | typescript | solid-js | P0 | `packages/opencode` | 3 | 2403 | 0 | checked | packages/opencode/package.json declares solid-js |
| `bun` | typescript | bun | P0 | `packages/ui` | 2 | 236 | 0 | checked | packages/ui/package.json declares @types/bun |
| `solid` | typescript | solid-js | P0 | `packages/ui` | 3 | 236 | 0 | checked | packages/ui/package.json declares solid-js |
| `vite` | typescript | vite | P1 | `packages/ui` | 2 | 236 | 0 | checked | config file packages/ui/vite.config.ts; packages/ui/package.json declares vite |
| `bun` | typescript | bun | P0 | `script/upstream` | 2 | 43 | 0 | checked | script/upstream/package.json declares @types/bun |

A StackPack is a reusable language + framework package; a ProjectProfile composes packs for one repository. A detected framework with no pack is `unchecked`, never a silent clean.

## Legal (152-ФЗ)

> Compliance checklist, not legal advice. This section proves only what code, configuration and documentation show. It cannot establish a lawful basis, a valid Roskomnadzor notification, a signed DPA or a completed incident response. Organisational facts stay `unchecked` until a lawyer or DPO attests them with a witness, date and reference. A clean code/config section does not make the processing lawful under 152-ФЗ.

2 code/config finding(s); 34 of 34 lawyer/DPO control(s) unchecked.

| category | articles | code checks | manual controls | findings | awaiting attestation |
| --- | --- | ---: | ---: | ---: | ---: |
| `consent` | 152-ФЗ ст. 6, 9 | 3 | 1 | 0 | 1 |
| `minimisation` | 152-ФЗ ст. 5 | 0 | 2 | 0 | 2 |
| `localisation` | 152-ФЗ ст. 18.1, 12 | 2 | 2 | 0 | 2 |
| `subject-rights` | 152-ФЗ ст. 14, 20, 21 | 2 | 3 | 0 | 3 |
| `protection` | 152-ФЗ ст. 19 | 2 | 3 | 1 | 3 |
| `organisational` | 152-ФЗ ст. 6 ч. 3, 18.1, 22 | 0 | 5 | 0 | 5 |
| `transparency` | 152-ФЗ ст. 18.1 | 2 | 1 | 1 | 1 |
| `incidents` | 152-ФЗ ст. 19, 21 | 0 | 3 | 0 | 3 |
| `marketing` | 152-ФЗ ст. 9; 38-ФЗ ст. 18 | 2 | 0 | 0 | 0 |
| `cookies` | 152-ФЗ ст. 9, 12 | 2 | 2 | 0 | 2 |
| `contracts` | 152-ФЗ ст. 6 ч. 3, 12 | 0 | 1 | 0 | 1 |
| `retention` | 152-ФЗ ст. 5 ч. 7, 21 | 1 | 3 | 0 | 3 |
| `access` | 152-ФЗ ст. 19 | 0 | 3 | 0 | 3 |
| `special-categories` | 152-ФЗ ст. 10, 11 | 1 | 3 | 0 | 3 |
| `employees` | ТК РФ ст. 86–88; 152-ФЗ ст. 5 | 0 | 2 | 0 | 2 |

### Code/config (proved from code, config and docs)

7/15 code check(s) found a file to examine in 3280 file(s).
not exercised (no matching file): legal/consent-prechecked, legal/consent-not-granular, legal/consent-withdrawal-missing, legal/subject-delete-missing, legal/subject-export-missing, legal/cross-border-tracker, legal/cookie-consent-missing, legal/marketing-opt-out-missing

- `PRIVACY.md:1` `legal/privacy-policy-incomplete` — article: 152-ФЗ ст. 18.1 ч. 2, ст. 22
  PRIVACY.md:1  WARNING  hypothesis
    rule: unknown/legal/privacy-policy-incomplete@1.0.0 (deterministic)
    message: [152-ФЗ ст. 18.1 ч. 2, ст. 22] privacy policy omits contact, responsible-person/DPO
    evidence:
      - PRIVACY.md:1 # Политика конфиденциальности NoCowboy **Последнее обновление:** 6 июля 2026 г. **Юрисдикция:** Российская Федерация (152-ФЗ «О персональных данных») --- ## 1.…
      - policy omits: contact, responsible-person/DPO
    repro: nocowboy audit legal
- `packages/opencode/src/nocowboy/provider/port.ts:114` `legal/tls-disabled` — article: 152-ФЗ ст. 19 ч. 1
  packages/opencode/src/nocowboy/provider/port.ts:114  ERROR  hypothesis
    rule: typescript/legal/tls-disabled@1.0.0 (deterministic)
    message: [152-ФЗ ст. 19 ч. 1] a transport option disables TLS or certificate verification; confirm whether the path can carry personal data
    evidence:
      - packages/opencode/src/nocowboy/provider/port.ts:114 if (port.transport.insecureTLS) init.tls = { rejectUnauthorized: false }
      - matched rejectUnauthorized["']?\s*:\s*false
    repro: nocowboy audit legal

### Requires lawyer/DPO (attestation, never auto-clean)

Attestation input: `nocowboy audit release-report --legal-attestations <file>` or `nocowboy audit full --report --legal-attestations <file>` (JSON array or `{ "attestations": [...] }`). Without the flag every control stays `unchecked`.

0/34 control(s) attested; 34 unchecked.

- `marketing-consent` [unchecked] 152-ФЗ ст. 9 ч. 1; 38-ФЗ ст. 18 — separate, provable opt-in for advertising and newsletters
  reason: no attestation: witness, date and reference are required
- `data-minimisation` [unchecked] 152-ФЗ ст. 5 ч. 1 п. 3 — every processed field has a stated purpose and is necessary
  reason: no attestation: witness, date and reference are required
- `purpose-limitation` [unchecked] 152-ФЗ ст. 5 ч. 2 — purposes are fixed, compatible and not reused for an unrelated purpose
  reason: no attestation: witness, date and reference are required
- `cross-border-notification` [unchecked] 152-ФЗ ст. 12 ч. 3 — Roskomnadzor notified before a cross-border transfer
  reason: no attestation: witness, date and reference are required
- `cloud-region-attestation` [unchecked] 152-ФЗ ст. 18.1 ч. 1 — provider contract fixes the Russian region for DB, object storage and backups
  reason: no attestation: witness, date and reference are required
- `rights-response-deadline` [unchecked] 152-ФЗ ст. 20 ч. 1 — subject requests answered within the legal deadline (documented SLA)
  reason: no attestation: witness, date and reference are required
- `rights-identity-verification` [unchecked] 152-ФЗ ст. 20 ч. 5 — identity verified before access, export or deletion
  reason: no attestation: witness, date and reference are required
- `rights-access-procedure` [unchecked] 152-ФЗ ст. 14, ст. 20 — documented request channel and a register of subject requests
  reason: no attestation: witness, date and reference are required
- `encryption-at-rest` [unchecked] 152-ФЗ ст. 19 ч. 1 — disk and backup encryption at rest with key management
  reason: no attestation: witness, date and reference are required
- `backup-restore` [unchecked] 152-ФЗ ст. 19 ч. 1 — backups restored in a drill; restore point recorded
  reason: no attestation: witness, date and reference are required
- `pentest` [unchecked] 152-ФЗ ст. 19 ч. 1 — independent penetration test / vulnerability assessment
  reason: no attestation: witness, date and reference are required
- `dpo-appointment` [unchecked] 152-ФЗ ст. 18.1 ч. 1 — responsible for personal-data processing appointed by order
  reason: no attestation: witness, date and reference are required
- `roskomnadzor-notification` [unchecked] 152-ФЗ ст. 22 ч. 1 — operator notified Roskomnadzor before processing
  reason: no attestation: witness, date and reference are required
- `processing-registry` [unchecked] 152-ФЗ ст. 18.1 ч. 2 — record of processing operations maintained
  reason: no attestation: witness, date and reference are required
- `policy-approval` [unchecked] 152-ФЗ ст. 18.1 ч. 2 — privacy policy and internal processing policy approved
  reason: no attestation: witness, date and reference are required
- `training` [unchecked] 152-ФЗ ст. 18.1 ч. 4 — staff handling personal data trained and briefed
  reason: no attestation: witness, date and reference are required
- `processors-list` [unchecked] 152-ФЗ ст. 18.1 ч. 2 — processors and third parties are listed in the published policy
  reason: no attestation: witness, date and reference are required
- `incident-plan` [unchecked] 152-ФЗ ст. 19 ч. 1, ст. 21 — incident response plan with roles and notification deadlines
  reason: no attestation: witness, date and reference are required
- `incident-notification` [unchecked] 152-ФЗ ст. 21 ч. 3.1 — Roskomnadzor notified of a personal-data incident within 24 hours
  reason: no attestation: witness, date and reference are required
- `incident-investigation` [unchecked] 152-ФЗ ст. 19 ч. 1 — incident investigated; cause and remediation recorded
  reason: no attestation: witness, date and reference are required
- `cookie-categories` [unchecked] 152-ФЗ ст. 9 — cookies classified (necessary/analytics/marketing) with per-category consent
  reason: no attestation: witness, date and reference are required
- `cookie-third-parties` [unchecked] 152-ФЗ ст. 9, ст. 18.1 — every cookie/tracker vendor is listed with its legal basis
  reason: no attestation: witness, date and reference are required
- `dpa-processors` [unchecked] 152-ФЗ ст. 6 ч. 3 — DPA / processing instruction signed with every processor
  reason: no attestation: witness, date and reference are required
- `destruction-acts` [unchecked] 152-ФЗ ст. 21 — destruction acts recorded when the retention period expires
  reason: no attestation: witness, date and reference are required
- `backup-deletion` [unchecked] 152-ФЗ ст. 21 — personal data is deleted from backups on destruction
  reason: no attestation: witness, date and reference are required
- `retention-policy` [unchecked] 152-ФЗ ст. 5 ч. 7 — retention periods set per data category and enforced by a purge job
  reason: no attestation: witness, date and reference are required
- `access-least-privilege` [unchecked] 152-ФЗ ст. 19 ч. 1 — role-based least-privilege access reviewed
  reason: no attestation: witness, date and reference are required
- `admin-mfa` [unchecked] 152-ФЗ ст. 19 ч. 1 — MFA enforced for administrators and privileged accounts
  reason: no attestation: witness, date and reference are required
- `access-audit-logs` [unchecked] 152-ФЗ ст. 19 ч. 1 — access to personal data is logged and reviewed
  reason: no attestation: witness, date and reference are required
- `biometric-consent` [unchecked] 152-ФЗ ст. 11 ч. 1 — separate written consent for biometric data
  reason: no attestation: witness, date and reference are required
- `children-parental-consent` [unchecked] 152-ФЗ ст. 9 — parental/guardian consent for minors' data
  reason: no attestation: witness, date and reference are required
- `special-storage` [unchecked] 152-ФЗ ст. 10 ч. 2 — special categories stored separately with stricter controls
  reason: no attestation: witness, date and reference are required
- `employee-data-perimeter` [unchecked] 152-ФЗ ст. 5; ТК РФ ст. 88 — employee personal data kept in a separate HR perimeter with its own access
  reason: no attestation: witness, date and reference are required
- `employee-consent` [unchecked] ТК РФ ст. 86–88 — employees informed and consented to processing where required
  reason: no attestation: witness, date and reference are required

Blocking (clean-corpus FP=0, proven by tests): legal/consent-prechecked, legal/pii-in-logs, legal/cross-border-tracker
Semantic share: `legal/pii-flow-review` is a hypothesis class for the semantic pass; it cannot become a confirmed finding without evidence.

## Design & Styles

968 finding(s) across 15 zone(s) (13 checked, 0 empty, 1 unchecked, 1 manual); 0 snapshot(s) compared, 0 without an artifact.

| zone | status | checks | files | findings |
| --- | --- | ---: | ---: | ---: |
| `tokens` | checked | 8 | 15 | 566 |
| `typography` | checked | 4 | 38 | 96 |
| `color-contrast` | checked | 1 | 21 | 3 |
| `themes` | checked | 1 | 4 | 1 |
| `semantic-colors` | checked | 0 | 6 | 0 |
| `interaction-states` | checked | 2 | 29 | 26 |
| `components` | checked | 1 | 17 | 5 |
| `breakpoints` | checked | 1 | 2 | 0 |
| `overflow` | checked | 1 | 65 | 1 |
| `z-index` | checked | 3 | 21 | 28 |
| `specificity` | checked | 2 | 65 | 160 |
| `cascade-layers` | checked | 2 | 2 | 20 |
| `dead-css` | checked | 4 | 65 | 62 |
| `visual-regression` | unchecked | 1 | 0 | 0 |
| `font-performance` | manual | 0 | 0 | 0 |

Unchecked zones (not clean):
- `visual-regression` — Visual regressions: no screenshot artifacts supplied

Attestation required (manual, not auto-checked):
- `font-performance` — Font delivery: binary font assets are not read by the deterministic source pass; size and subsetting need an attestation

Screenshots without an artifact: none

Stylesheets not read: none

Excluded by the shared asset scope policy (fixture/generated/backlog):
- backlog (138 file(s)): docs/backlog/1.27.0/harness-audit-cascade.md, docs/backlog/1.27.0/harness-boot-latency.md, docs/backlog/1.27.0/harness-lock-reaper.md, docs/backlog/1.27.0/harness-timerfd-leak.md, docs/backlog/1.27.0/harness-verify-runner-generic.md
- fixture (220 file(s)): packages/llm/test/fixtures/recordings/anthropic-messages-cache/writes-then-reads-cache-control-on-identical-second-call.json, packages/llm/test/fixtures/recordings/anthropic-messages/accepts-malformed-assistant-tool-order-with-default-patch.json, packages/llm/test/fixtures/recordings/anthropic-messages/claude-opus-4-7-drives-a-tool-loop.json, packages/llm/test/fixtures/recordings/anthropic-messages/rejects-malformed-assistant-tool-order-without-patch.json, packages/llm/test/fixtures/recordings/anthropic-messages/streams-text.json

Blocking (clean-corpus FP=0, proven by tests): `design/token/hardcoded-radius`, `design/token/hardcoded-shadow`, `design/token/hardcoded-font`, `design/token/duplicate`, `design/token/drift`, `design/typography/hardcoded-size`, `design/typography/line-height`, `design/typography/long-measure`, `design/typography/inconsistent-scale`, `design/color/contrast`, `design/theme/unpaired-foreground`, `design/state/missing-focus-visible`, `design/state/focus-outline-removed`, `design/component/inconsistent-variant`, `design/layout/ad-hoc-breakpoint`, `design/layout/root-overflow-hidden`, `design/layout/z-index-extreme`, `design/layout/z-index-scale`, `design/css/id-selector`, `design/css/high-specificity`, `design/css/duplicate-declaration`, `design/css/redundant-declaration`, `design/css/empty-rule`, `design/css/important-outside-layer`, `design/visual/regression`
## UI/UX and accessibility (WCAG 2.2)

> Deterministic checks prove a lexical fact; semantic claims stay `hypothesis` until the verifier confirms them. A manual control is `unchecked` without an attestation.

285 finding(s) (285 deterministic, 0 semantic); 7/8 category(ies) checked; 17 unchecked zone(s).

Files: 2309 UI file(s) — markup 295, style 65, document 1, manifest 2.

| category | status | checks | manual | findings |
| --- | --- | ---: | ---: | ---: |
| `accessibility` | checked | 13 | 1 | 48 |
| `keyboard` | checked | 6 | 1 | 6 |
| `states` | checked | 7 | 1 | 45 |
| `forms` | checked | 5 | 0 | 17 |
| `dangerous` | checked | 3 | 0 | 48 |
| `responsive` | checked | 6 | 2 | 0 |
| `i18n` | checked | 7 | 0 | 511 |
| `semantic` | unchecked | 5 | 1 | 0 |

### Deterministic findings (proof in source or styles)

- `packages/opencode/src/cli/cmd/run/footer.permission.tsx:275` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/opencode/src/cli/cmd/run/footer.permission.tsx:275  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.permission.tsx:275 error
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.question.tsx:349` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/opencode/src/cli/cmd/run/footer.question.tsx:349  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.question.tsx:349 error
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:340` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:340  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:340 error
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/permission.tsx:116` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/permission.tsx:116  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/permission.tsx:116 error
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/question.tsx:469` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/question.tsx:469  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/question.tsx:469 error
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/components/editor-screen.tsx:75` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/opencode/src/nocowboy/components/editor-screen.tsx:75  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/opencode/src/nocowboy/components/editor-screen.tsx:75 error
    repro: nocowboy audit full --report
- `packages/ui/src/components/text-reveal.stories.tsx:32` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/ui/src/components/text-reveal.stories.tsx:32  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/ui/src/components/text-reveal.stories.tsx:32 error
    repro: nocowboy audit full --report
- `packages/ui/src/components/thinking-heading.stories.tsx:25` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/ui/src/components/thinking-heading.stories.tsx:25  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/ui/src/components/thinking-heading.stories.tsx:25 error
    repro: nocowboy audit full --report
- `packages/ui/src/components/timeline-playground.stories.tsx:1379` `a11y/error-identification-missing` (hypothesis) — WCAG 2.2 3.3.1
  packages/ui/src/components/timeline-playground.stories.tsx:1379  WARNING  hypothesis
    rule: typescript/a11y/error-identification-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 3.3.1] validation error text is not associated with the field (no aria-invalid, aria-describedby, aria-errormessage or role=alert)
    evidence:
      - packages/ui/src/components/timeline-playground.stories.tsx:1379 error
    repro: nocowboy audit full --report
- `packages/ui/src/components/scroll-view.css:11` `a11y/focus-outline-removed` (hypothesis) — WCAG 2.2 2.4.7
  packages/ui/src/components/scroll-view.css:11  WARNING  hypothesis
    rule: css/a11y/focus-outline-removed@1.0.0 (deterministic)
    message: [WCAG 2.2 2.4.7] outline is removed without a :focus-visible replacement
    evidence:
      - packages/ui/src/components/scroll-view.css:11 outline: none
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.command.tsx:226` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/cli/cmd/run/footer.command.tsx:226  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <input> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:226 <input width="100%" focusedBackgroundColor={props.theme().surface} focusedTextColor={props.theme().text} placeholder={props.placeholder} placeholderColor={prop…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.permission.tsx:96` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/cli/cmd/run/footer.permission.tsx:96  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.permission.tsx:96 <textarea id="run-direct-footer-permission-reject" width="100%" minHeight={1} maxHeight={3} wrapMode="word" placeholder={"Tell NoCowboy what to do differently"…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.prompt.tsx:214` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/cli/cmd/run/footer.prompt.tsx:214  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:214 <textarea id="run-direct-footer-composer" width="100%" minHeight={TEXTAREA_MIN_ROWS} maxHeight={TEXTAREA_MAX_ROWS} wrapMode="word" placeholder={props.placehold…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.question.tsx:485` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/cli/cmd/run/footer.question.tsx:485  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.question.tsx:485 <textarea id="run-direct-footer-question-custom" width="100%" minHeight={1} maxHeight={4} wrapMode="word" placeholder="Type your own answer" placeholderColor={…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/tui/ui/dialog-export-options.tsx:99` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/cli/cmd/tui/ui/dialog-export-options.tsx:99  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/cli/cmd/tui/ui/dialog-export-options.tsx:99 <textarea onSubmit={() => { props.onConfirm?.({ filename: textarea.plainText, thinking: store.thinking, toolDetails: store.toolDetails, assistantMetadata: stor…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/tui/ui/dialog-prompt.tsx:62` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/cli/cmd/tui/ui/dialog-prompt.tsx:62  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/cli/cmd/tui/ui/dialog-prompt.tsx:62 <textarea onSubmit={() => { if (props.busy) return props.onConfirm?.(textarea.plainText.trim()) }} height={3} ref={(val: TextareaRenderable) => { textarea = va…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/tui/ui/dialog-select.tsx:384` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/cli/cmd/tui/ui/dialog-select.tsx:384  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <input> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/cli/cmd/tui/ui/dialog-select.tsx:384 <input onInput={(e) => { batch(() => { setStore("filter", e) props.onFilter?.(e) }) }} focusedBackgroundColor={theme.backgroundPanel} cursorColor={theme.primar…
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:1862` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:1862  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:1862 <textarea placeholder={placeholderText()} placeholderColor={theme.textMuted} textColor={leader() ? theme.textMuted : theme.text} focusedTextColor={leader() ? t…
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-field-row.tsx:127` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-field-row.tsx:127  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <input> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/settings-field-row.tsx:127 <input ref={focus} flexGrow={1} value={initial()} placeholder={placeholder()} focusedBackgroundColor={theme.backgroundPanel} focusedTextColor={theme.text} curs…
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/permission.tsx:584` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/permission.tsx:584  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/permission.tsx:584 <textarea ref={(val: TextareaRenderable) => { input = val val.traits = { status: "REJECT" } }} focused textColor={theme.text} focusedTextColor={theme.text} cur…
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/question.tsx:426` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/question.tsx:426  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/question.tsx:426 <textarea ref={(val: TextareaRenderable) => { textarea = val val.traits = { status: "ANSWER" } queueMicrotask(() => { val.focus() val.gotoLineEnd() }) }} initi…
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/components/editor-screen.tsx:569` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/opencode/src/nocowboy/components/editor-screen.tsx:569  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/opencode/src/nocowboy/components/editor-screen.tsx:569 <textarea ref={(value: TextareaRenderable) => { area = value value.focus() }} initialValue={workbench.draft() ?? workbench.file()!.content} onContentChange={()…
    repro: nocowboy audit full --report
- `packages/ui/src/components/file-search.tsx:30` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/ui/src/components/file-search.tsx:30  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <input> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/ui/src/components/file-search.tsx:30 <input ref={props.setInput} placeholder={i18n.t("ui.fileSearch.placeholder")} value={props.query()} class="w-40 bg-transparent outline-none text-14-regular tex…
    repro: nocowboy audit full --report
- `packages/ui/src/components/line-comment.tsx:312` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/ui/src/components/line-comment.tsx:312  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/ui/src/components/line-comment.tsx:312 <textarea ref={(el) => { refs.textarea = el }} data-slot="line-comment-textarea" rows={split.rows ?? 3} placeholder={split.placeholder ?? i18n.t("ui.lineCommen…
    repro: nocowboy audit full --report
- `packages/ui/src/components/shell-submessage-motion.stories.tsx:255` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/ui/src/components/shell-submessage-motion.stories.tsx:255  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <input> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/ui/src/components/shell-submessage-motion.stories.tsx:255 <input value={text()} onInput={(e) => setState("text", e.currentTarget.value)} style={{ width: "420px", "max-width": "100%", padding: "6px 8px", "border-radius…
      - packages/ui/src/components/shell-submessage-motion.stories.tsx:272 <input type="range" min={0.05} max={1.5} step={0.01} value={visualDuration()} onInput={(e) => setState("visualDuration", Number(e.currentTarget.value))} />
      - packages/ui/src/components/shell-submessage-motion.stories.tsx:285 <input type="range" min={0} max={0.5} step={0.01} value={bounce()} onInput={(e) => setState("bounce", Number(e.currentTarget.value))} />
      - packages/ui/src/components/shell-submessage-motion.stories.tsx:318 <input type="range" min={0} max={1400} step={10} value={fadeMs()} onInput={(e) => setState("fadeMs", Number(e.currentTarget.value))} />
      - packages/ui/src/components/shell-submessage-motion.stories.tsx:331 <input type="range" min={0} max={14} step={0.5} value={blur()} onInput={(e) => setState("blur", Number(e.currentTarget.value))} />
    repro: nocowboy audit full --report
- `packages/ui/src/components/thinking-heading.stories.tsx:698` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/ui/src/components/thinking-heading.stories.tsx:698  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <input> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/ui/src/components/thinking-heading.stories.tsx:698 <input type="range" class="heading-slider" min={200} max={1400} step={50} value={duration()} onInput={(e) => setState("duration", Number(e.currentTarget.value)…
      - packages/ui/src/components/thinking-heading.stories.tsx:712 <input type="range" class="heading-slider" min={0} max={16} step={0.5} value={blur()} onInput={(e) => setState("blur", Number(e.currentTarget.value))} />
      - packages/ui/src/components/thinking-heading.stories.tsx:726 <input type="range" class="heading-slider" min={4} max={120} step={1} value={travel()} onInput={(e) => setState("travel", Number(e.currentTarget.value))} />
      - packages/ui/src/components/thinking-heading.stories.tsx:740 <input type="range" class="heading-slider" min={1} max={2.2} step={0.05} value={bounce()} onInput={(e) => setState("bounce", Number(e.currentTarget.value))} />
      - packages/ui/src/components/thinking-heading.stories.tsx:756 <input type="range" class="heading-slider" min={0} max={50} step={1} value={maskSize()} onInput={(e) => setState("maskSize", Number(e.currentTarget.value))} />
      - packages/ui/src/components/thinking-heading.stories.tsx:772 <input type="range" class="heading-slider" min={0} max={60} step={1} value={maskPad()} onInput={(e) => setState("maskPad", Number(e.currentTarget.value))} />
      - packages/ui/src/components/thinking-heading.stories.tsx:786 <input type="range" class="heading-slider" min={0} max={80} step={1} value={maskHeight()} onInput={(e) => setState("maskHeight", Number(e.currentTarget.value))…
    repro: nocowboy audit full --report
- `packages/ui/src/components/timeline-playground.stories.tsx:1632` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/ui/src/components/timeline-playground.stories.tsx:1632  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <input> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/ui/src/components/timeline-playground.stories.tsx:1632 <input ref={pick!} type="file" accept=".json,application/json" onChange={importFile} style={{ display: "none" }} />
      - packages/ui/src/components/timeline-playground.stories.tsx:1833 <input type="range" min={ctrl.min ?? "0"} max={ctrl.max ?? "100"} step={ctrl.step ?? "1"} value={css[ctrl.key] ?? defaults[ctrl.key] ?? ctrl.initial} onInput={…
    repro: nocowboy audit full --report
- `packages/ui/src/components/todo-panel-motion.stories.tsx:277` `a11y/form-control-label-missing` (confirmed) — WCAG 2.2 1.3.1, 4.1.2
  packages/ui/src/components/todo-panel-motion.stories.tsx:277  ERROR  confirmed
    rule: typescript/a11y/form-control-label-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.3.1, 4.1.2] <textarea> has no associated <label>, aria-label, aria-labelledby or title
    evidence:
      - packages/ui/src/components/todo-panel-motion.stories.tsx:277 <textarea placeholder="Ask Kilo to keep working..." />
    repro: nocowboy audit full --report
- `packages/ui/src/components/line-comment.tsx:374` `a11y/icon-button-no-label` (hypothesis) — WCAG 2.2 4.1.2
  packages/ui/src/components/line-comment.tsx:374  WARNING  hypothesis
    rule: typescript/a11y/icon-button-no-label@1.0.0 (deterministic)
    message: [WCAG 2.2 4.1.2] icon-only <button> has no aria-label, aria-labelledby or title
    evidence:
      - packages/ui/src/components/line-comment.tsx:374 <button type="button" data-slot="line-comment-mention-item" data-active={mention.active() === item.path ? "" : undefined} onMouseDown={(event) => event.prevent…
    repro: nocowboy audit full --report
- `packages/ui/src/components/avatar.tsx:51` `a11y/img-alt-missing` (confirmed) — WCAG 2.2 1.1.1
  packages/ui/src/components/avatar.tsx:51  ERROR  confirmed
    rule: typescript/a11y/img-alt-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 1.1.1] <img> has no alt, aria-label, aria-labelledby or aria-hidden
    evidence:
      - packages/ui/src/components/avatar.tsx:51 <img src={src()} draggable={false} data-slot="avatar-image" />
    repro: nocowboy audit full --report
- `packages/ui/src/components/basic-tool.tsx:161` `a11y/interactive-no-role` (confirmed) — WCAG 2.2 2.1.1, 4.1.2
  packages/ui/src/components/basic-tool.tsx:161  ERROR  confirmed
    rule: typescript/a11y/interactive-no-role@1.0.0 (deterministic)
    message: [WCAG 2.2 2.1.1, 4.1.2] <span> handles a click but has no role or tabindex, so it is not exposed as a control
    evidence:
      - packages/ui/src/components/basic-tool.tsx:161 <span data-slot="basic-tool-tool-subtitle" classList={{ [title().subtitleClass ?? ""]: !!title().subtitleClass, clickable: !!props.onSubtitleClick, }} onClick=…
    repro: nocowboy audit full --report
- `packages/ui/src/components/line-comment.tsx:112` `a11y/interactive-no-role` (confirmed) — WCAG 2.2 2.1.1, 4.1.2
  packages/ui/src/components/line-comment.tsx:112  ERROR  confirmed
    rule: typescript/a11y/interactive-no-role@1.0.0 (deterministic)
    message: [WCAG 2.2 2.1.1, 4.1.2] <div> handles a click but has no role or tabindex, so it is not exposed as a control
    evidence:
      - packages/ui/src/components/line-comment.tsx:112 <div data-slot="line-comment-popover" data-inline-body="" classList={{ [props.popoverClass ?? ""]: !!props.popoverClass, }} on:mousedown={(e) => e.stopPropagat…
    repro: nocowboy audit full --report
- `packages/ui/src/components/session-review.tsx:128` `a11y/interactive-no-role` (confirmed) — WCAG 2.2 2.1.1, 4.1.2
  packages/ui/src/components/session-review.tsx:128  ERROR  confirmed
    rule: typescript/a11y/interactive-no-role@1.0.0 (deterministic)
    message: [WCAG 2.2 2.1.1, 4.1.2] <div> handles a click but has no role or tabindex, so it is not exposed as a control
    evidence:
      - packages/ui/src/components/session-review.tsx:128 <div onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
    repro: nocowboy audit full --report
- `packages/ui/src/components/session-turn.tsx:406` `a11y/interactive-no-role` (confirmed) — WCAG 2.2 2.1.1, 4.1.2
  packages/ui/src/components/session-turn.tsx:406  ERROR  confirmed
    rule: typescript/a11y/interactive-no-role@1.0.0 (deterministic)
    message: [WCAG 2.2 2.1.1, 4.1.2] <div> handles a click but has no role or tabindex, so it is not exposed as a control | [WCAG 2.2 2.1.1, 4.1.2] <span> handles a click but has no role or tabindex, so it is not exposed as a control | [WCAG 2.2 2.1.1, 4.1.2] <div> handles a click but has no role or tabindex, so it is not exposed as a control
    evidence:
      - packages/ui/src/components/session-turn.tsx:406 <div onClick={autoScroll.handleInteraction}>
      - packages/ui/src/components/session-turn.tsx:464 <span data-slot="session-turn-diffs-toggle" onClick={toggleAll}>
      - packages/ui/src/components/session-turn.tsx:537 <div data-slot="session-turn-diffs-more" onClick={toggleAll}>
    repro: nocowboy audit full --report
- `packages/ui/src/components/accordion.css:107` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/accordion.css:107  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/accordion.css:107 @keyframes slideDown
    repro: nocowboy audit full --report
- `packages/ui/src/components/collapsible.css:132` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/collapsible.css:132  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/collapsible.css:132 @keyframes slideDown
    repro: nocowboy audit full --report
- `packages/ui/src/components/context-menu.css:19` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/context-menu.css:19  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/context-menu.css:19 animation: contextMenuContentHide var(--transition-duration) var(--transition-easing) forwards
    repro: nocowboy audit full --report
- `packages/ui/src/components/dialog.css:139` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/dialog.css:139  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/dialog.css:139 animation: contentHide 100ms ease-in forwards
    repro: nocowboy audit full --report
- `packages/ui/src/components/dropdown-menu.css:20` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/dropdown-menu.css:20  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/dropdown-menu.css:20 animation: dropdown-menu-close 0.15s ease-out
    repro: nocowboy audit full --report
- `packages/ui/src/components/hover-card.css:27` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/hover-card.css:27  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/hover-card.css:27 animation: hover-card-close 0.15s ease-out
    repro: nocowboy audit full --report
- `packages/ui/src/components/list.css:7` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/list.css:7  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/list.css:7 @keyframes scroll
    repro: nocowboy audit full --report
- `packages/ui/src/components/popover.css:23` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/popover.css:23  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/popover.css:23 animation: popover-close 0.15s ease-out
    repro: nocowboy audit full --report
- `packages/ui/src/components/progress.css:51` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/progress.css:51  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/progress.css:51 animation: progress-indeterminate 1.3s ease-in-out infinite
    repro: nocowboy audit full --report
- `packages/ui/src/components/select.css:104` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/select.css:104  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/select.css:104 animation: select-open 0.15s ease-out
    repro: nocowboy audit full --report
- `packages/ui/src/components/spinner.tsx:41` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/spinner.tsx:41  WARNING  hypothesis
    rule: typescript/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/spinner.tsx:41 animation: square.corner
    repro: nocowboy audit full --report
- `packages/ui/src/components/toast.css:56` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/toast.css:56  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/toast.css:56 animation: toastPopIn 150ms ease-out
    repro: nocowboy audit full --report
- `packages/ui/src/components/typewriter.css:1` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/components/typewriter.css:1  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/components/typewriter.css:1 @keyframes blink
    repro: nocowboy audit full --report
- `packages/ui/src/styles/animations.css:6` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/styles/animations.css:6  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/styles/animations.css:6 @keyframes pulse-opacity
    repro: nocowboy audit full --report
- `packages/ui/src/styles/tailwind/utilities.css:30` `a11y/reduced-motion-missing` (hypothesis) — WCAG 2.2 2.3.3
  packages/ui/src/styles/tailwind/utilities.css:30  WARNING  hypothesis
    rule: css/a11y/reduced-motion-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.3.3] animation is defined without a prefers-reduced-motion fallback
    evidence:
      - packages/ui/src/styles/tailwind/utilities.css:30 animation: fadeUp 0.4s ease-out forwards
    repro: nocowboy audit full --report
- `packages/app/src/app.tsx:30` `a11y/skip-link-missing` (hypothesis) — WCAG 2.2 2.4.1
  packages/app/src/app.tsx:30  WARNING  hypothesis
    rule: typescript/a11y/skip-link-missing@1.0.0 (deterministic)
    message: [WCAG 2.2 2.4.1] page has repeated navigation and <main> but no skip link
    evidence:
      - packages/app/src/app.tsx:30 <main class="app-main">
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:100` `i18n/hardcoded-date-locale` (hypothesis) — UX i18n
  packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:100  INFO  hypothesis
    rule: typescript/i18n/hardcoded-date-locale@1.0.0 (deterministic)
    message: date/number formatting hardcodes the "en-US" locale
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:100 Intl.NumberFormat("en-US"
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/feature-plugins/sidebar/context.tsx:28` `i18n/hardcoded-date-locale` (hypothesis) — UX i18n
  packages/opencode/src/nocowboy/cli/cmd/tui/feature-plugins/sidebar/context.tsx:28  INFO  hypothesis
    rule: typescript/i18n/hardcoded-date-locale@1.0.0 (deterministic)
    message: date/number formatting hardcodes the "en-US" locale
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/feature-plugins/sidebar/context.tsx:28 Intl.NumberFormat("en-US"
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx:688` `i18n/hardcoded-date-locale` (hypothesis) — UX i18n
  packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx:688  INFO  hypothesis
    rule: typescript/i18n/hardcoded-date-locale@1.0.0 (deterministic)
    message: date/number formatting hardcodes the "ru-RU" locale
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/sidebar.tsx:688 toLocaleTimeString("ru-RU"
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/subagent-footer.tsx:51` `i18n/hardcoded-date-locale` (hypothesis) — UX i18n
  packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/subagent-footer.tsx:51  INFO  hypothesis
    rule: typescript/i18n/hardcoded-date-locale@1.0.0 (deterministic)
    message: date/number formatting hardcodes the "en-US" locale
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/routes/session/subagent-footer.tsx:51 Intl.NumberFormat("en-US"
    repro: nocowboy audit full --report
- `packages/app/src/routes/session.tsx:50` `i18n/hardcoded-number-format` (hypothesis) — UX i18n
  packages/app/src/routes/session.tsx:50  INFO  hypothesis
    rule: typescript/i18n/hardcoded-number-format@1.0.0 (deterministic)
    message: number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat
    evidence:
      - packages/app/src/routes/session.tsx:50 .toFixed(4)
      - packages/app/src/routes/session.tsx:75 .toFixed(4)
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx:76` `i18n/hardcoded-number-format` (hypothesis) — UX i18n
  packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx:76  INFO  hypothesis
    rule: typescript/i18n/hardcoded-number-format@1.0.0 (deterministic)
    message: number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx:76 .toFixed(4)
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx:76 .toFixed(2)
    repro: nocowboy audit full --report
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:124` `i18n/hardcoded-number-format` (hypothesis) — UX i18n
  packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:124  INFO  hypothesis
    rule: typescript/i18n/hardcoded-number-format@1.0.0 (deterministic)
    message: number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat
    evidence:
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:124 .toFixed(1)
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:464 .toFixed(2)
      - packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/index.tsx:464 .toFixed(1)
    repro: nocowboy audit full --report
- `packages/ui/src/components/shell-submessage-motion.stories.tsx:280` `i18n/hardcoded-number-format` (hypothesis) — UX i18n
  packages/ui/src/components/shell-submessage-motion.stories.tsx:280  INFO  hypothesis
    rule: typescript/i18n/hardcoded-number-format@1.0.0 (deterministic)
    message: number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat
    evidence:
      - packages/ui/src/components/shell-submessage-motion.stories.tsx:280 .toFixed(2)
      - packages/ui/src/components/shell-submessage-motion.stories.tsx:293 .toFixed(2)
    repro: nocowboy audit full --report
- `packages/ui/src/components/text-reveal.stories.tsx:263` `i18n/hardcoded-number-format` (hypothesis) — UX i18n
  packages/ui/src/components/text-reveal.stories.tsx:263  INFO  hypothesis
    rule: typescript/i18n/hardcoded-number-format@1.0.0 (deterministic)
    message: number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat
    evidence:
      - packages/ui/src/components/text-reveal.stories.tsx:263 .toFixed(2)
      - packages/ui/src/components/text-reveal.stories.tsx:277 .toFixed(2)
    repro: nocowboy audit full --report
- `packages/ui/src/components/thinking-heading.stories.tsx:750` `i18n/hardcoded-number-format` (hypothesis) — UX i18n
  packages/ui/src/components/thinking-heading.stories.tsx:750  INFO  hypothesis
    rule: typescript/i18n/hardcoded-number-format@1.0.0 (deterministic)
    message: number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat
    evidence:
      - packages/ui/src/components/thinking-heading.stories.tsx:750 .toFixed(2)
      - packages/ui/src/components/thinking-heading.stories.tsx:846 .toFixed(2)
    repro: nocowboy audit full --report
- `packages/ui/src/components/todo-panel-motion.stories.tsx:335` `i18n/hardcoded-number-format` (hypothesis) — UX i18n
  packages/ui/src/components/todo-panel-motion.stories.tsx:335  INFO  hypothesis
    rule: typescript/i18n/hardcoded-number-format@1.0.0 (deterministic)
    message: number is formatted with toFixed() next to a literal currency symbol; use Intl.NumberFormat
    evidence:
      - packages/ui/src/components/todo-panel-motion.stories.tsx:335 .toFixed(2)
      - packages/ui/src/components/todo-panel-motion.stories.tsx:373 .toFixed(2)
      - packages/ui/src/components/todo-panel-motion.stories.tsx:411 .toFixed(2)
      - packages/ui/src/components/todo-panel-motion.stories.tsx:449 .toFixed(2)
    repro: nocowboy audit full --report
- `packages/app/index.html:34` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/index.html:34  INFO  hypothesis
    rule: html/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "You need to enable JavaScript to run the NoCowboy web client."
    evidence:
      - packages/app/index.html:34 >You need to enable JavaScript to run the NoCowboy web client.<
    repro: nocowboy audit full --report
- `packages/app/src/components/approvals-tray.tsx:101` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/src/components/approvals-tray.tsx:101  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing aria-label is hardcoded: "Approvals tray"
    evidence:
      - packages/app/src/components/approvals-tray.tsx:101 <aside class="tray" aria-label="Approvals tray" aria-live="polite">
    repro: nocowboy audit full --report
- `packages/app/src/components/session-parts.tsx:71` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/src/components/session-parts.tsx:71  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "Files changed"
    evidence:
      - packages/app/src/components/session-parts.tsx:71 >Files changed<
    repro: nocowboy audit full --report
- `packages/app/src/routes/composer.tsx:179` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/src/routes/composer.tsx:179  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "Sent — you can lock your phone." | user-facing string is hardcoded: "The draft could not be saved on this device. Keep this screen open." | user-facing string is hardcoded: "Project default" | user-facing string is hardcoded: "Project default" | user-facing string is hardcoded: "Transcribing…" | user-facing string is hardcoded: "New task" | user-facing string is hardcoded: "Type a task" | user-facing string is hardcoded: "Send it, lock the phone, and the answer arrives over the live stream." | user-facing string is hardcoded: "No workspace selected." | user-facing string is hardcoded: "Choose a project" | user-facing placeholder is hardcoded: "Type a task, or hold the microphone and speak."
    evidence:
      - packages/app/src/routes/composer.tsx:179 > Sent — you can lock your phone. <
      - packages/app/src/routes/composer.tsx:184 > The draft could not be saved on this device. Keep this screen open. <
      - packages/app/src/routes/composer.tsx:213 >Project default<
      - packages/app/src/routes/composer.tsx:232 >Project default<
      - packages/app/src/routes/composer.tsx:246 > Transcribing… <
      - packages/app/src/routes/composer.tsx:390 >New task<
      - packages/app/src/routes/composer.tsx:391 >Type a task<
      - packages/app/src/routes/composer.tsx:392 >Send it, lock the phone, and the answer arrives over the live stream.<
      - packages/app/src/routes/composer.tsx:397 >No workspace selected.<
      - packages/app/src/routes/composer.tsx:398 > Choose a project <
      - packages/app/src/routes/composer.tsx:251 <textarea ref={textarea} class="prompt-input" rows={3} placeholder="Type a task, or hold the microphone and speak." aria-label="Prompt" value={state().text} on…
    repro: nocowboy audit full --report
- `packages/app/src/routes/home.tsx:25` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/src/routes/home.tsx:25  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "Step 1 of 3" | user-facing string is hardcoded: "Choose a workspace" | user-facing string is hardcoded: "x-nocowboy-directory" | user-facing string is hardcoded: "Current directory" | user-facing string is hardcoded: "Open sessions" | user-facing string is hardcoded: "Loading projects…" | user-facing string is hardcoded: "No projects have been opened by the server yet."
    evidence:
      - packages/app/src/routes/home.tsx:25 >Step 1 of 3<
      - packages/app/src/routes/home.tsx:26 >Choose a workspace<
      - packages/app/src/routes/home.tsx:29 >x-nocowboy-directory<
      - packages/app/src/routes/home.tsx:34 >Current directory<
      - packages/app/src/routes/home.tsx:36 > Open sessions <
      - packages/app/src/routes/home.tsx:47 >Loading projects…<
      - packages/app/src/routes/home.tsx:51 >No projects have been opened by the server yet.<
    repro: nocowboy audit full --report
- `packages/app/src/routes/not-found.tsx:7` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/src/routes/not-found.tsx:7  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "No route here." | user-facing string is hardcoded: "The client router did not match this path." | user-facing string is hardcoded: "Return home"
    evidence:
      - packages/app/src/routes/not-found.tsx:7 >No route here.<
      - packages/app/src/routes/not-found.tsx:8 >The client router did not match this path.<
      - packages/app/src/routes/not-found.tsx:10 > Return home <
    repro: nocowboy audit full --report
- `packages/app/src/routes/session.tsx:45` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/src/routes/session.tsx:45  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "Step 3 of 3" | user-facing string is hardcoded: "Waiting for the first message…" | user-facing string is hardcoded: "Load history"
    evidence:
      - packages/app/src/routes/session.tsx:45 >Step 3 of 3<
      - packages/app/src/routes/session.tsx:62 >Waiting for the first message…<
      - packages/app/src/routes/session.tsx:87 > Load history <
    repro: nocowboy audit full --report
- `packages/app/src/routes/sessions.tsx:22` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/app/src/routes/sessions.tsx:22  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "Step 2 of 3" | user-facing string is hardcoded: "Control server unreachable" | user-facing string is hardcoded: "No workspace selected." | user-facing string is hardcoded: "Choose a project" | user-facing string is hardcoded: "New task" | user-facing string is hardcoded: "Change project" | user-facing string is hardcoded: "Loading sessions…" | user-facing string is hardcoded: "This project has no sessions yet."
    evidence:
      - packages/app/src/routes/sessions.tsx:22 >Step 2 of 3<
      - packages/app/src/routes/sessions.tsx:27 >Control server unreachable<
      - packages/app/src/routes/sessions.tsx:52 >No workspace selected.<
      - packages/app/src/routes/sessions.tsx:53 > Choose a project <
      - packages/app/src/routes/sessions.tsx:68 > New task <
      - packages/app/src/routes/sessions.tsx:71 > Change project <
      - packages/app/src/routes/sessions.tsx:81 >Loading sessions…<
      - packages/app/src/routes/sessions.tsx:85 >This project has no sessions yet.<
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.command.tsx:226` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/run/footer.command.tsx:226  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "commands: Accessor" | user-facing string is hardcoded: "variants: Accessor" | user-facing string is hardcoded: "variants: Accessor" | user-facing string is hardcoded: "current: Accessor" | user-facing string is hardcoded: "providers: Accessor" | user-facing string is hardcoded: "current: Accessor" | user-facing placeholder is hardcoded: "props.placeholder" | user-facing title is hardcoded: "Select variant" | user-facing title is hardcoded: "Select model"
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:274 > commands: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:275 > variants: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:427 > variants: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:428 > current: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:524 > providers: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:525 > current: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:226 <input width="100%" focusedBackgroundColor={props.theme().surface} focusedTextColor={props.theme().text} placeholder={props.placeholder} placeholderColor={prop…
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:492 <PanelShell id="run-direct-footer-variant-panel" title="Select variant" query={query()} count={items().length} total={entries().length} placeholder="Search" th…
      - packages/opencode/src/cli/cmd/run/footer.command.tsx:612 <PanelShell id="run-direct-footer-model-panel" title="Select model" query={query()} count={items().length} total={entries().length} placeholder="Search" theme=…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.menu.tsx:117` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/run/footer.menu.tsx:117  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "items: Accessor" | user-facing string is hardcoded: "selected: Accessor" | user-facing string is hardcoded: "offset: Accessor" | user-facing string is hardcoded: "rows: Accessor"
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.menu.tsx:117 > items: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.menu.tsx:118 > selected: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.menu.tsx:119 > offset: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.menu.tsx:120 > rows: Accessor<
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.permission.tsx:96` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/run/footer.permission.tsx:96  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "void | Promise" | user-facing string is hardcoded: "Waiting for permission event..." | user-facing string is hardcoded: "No diff provided" | user-facing string is hardcoded: "Waiting for permission event..." | user-facing placeholder is hardcoded: ""Tell NoCowboy what to do differently""
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.permission.tsx:140 > void | Promise<
      - packages/opencode/src/cli/cmd/run/footer.permission.tsx:332 > Waiting for permission event... <
      - packages/opencode/src/cli/cmd/run/footer.permission.tsx:400 >No diff provided<
      - packages/opencode/src/cli/cmd/run/footer.permission.tsx:457 > Waiting for permission event... <
      - packages/opencode/src/cli/cmd/run/footer.permission.tsx:96 <textarea id="run-direct-footer-permission-reject" width="100%" minHeight={1} maxHeight={3} wrapMode="word" placeholder={"Tell NoCowboy what to do differently"…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.prompt.tsx:68` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/run/footer.prompt.tsx:68  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "agents: Accessor" | user-facing string is hardcoded: "resources: Accessor" | user-facing string is hardcoded: "commands: Accessor" | user-facing string is hardcoded: "keybinds: FooterKeybinds
  state: Accessor" | user-facing string is hardcoded: "view: Accessor" | user-facing string is hardcoded: "prompt: Accessor" | user-facing string is hardcoded: "width: Accessor" | user-facing string is hardcoded: "theme: Accessor" | user-facing string is hardcoded: "boolean | Promise" | user-facing string is hardcoded: "bindings: Accessor" | user-facing string is hardcoded: "visible: Accessor" | user-facing string is hardcoded: "options: Accessor" | user-facing string is hardcoded: "selected: Accessor" | user-facing string is hardcoded: "offset: Accessor" | user-facing string is hardcoded: "rows: Accessor"
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:68 > agents: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:69 > resources: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:70 > commands: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:71 > keybinds: FooterKeybinds state: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:73 > view: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:74 > prompt: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:75 > width: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:76 > theme: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:79 > boolean | Promise<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:90 > bindings: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:91 > visible: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:92 > options: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:93 > selected: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:94 > offset: Accessor<
      - packages/opencode/src/cli/cmd/run/footer.prompt.tsx:95 > rows: Accessor<
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.question.tsx:49` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/run/footer.question.tsx:49  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "void | Promise" | user-facing string is hardcoded: "Waiting for question event..." | user-facing placeholder is hardcoded: "Type your own answer"
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.question.tsx:49 > void | Promise<
      - packages/opencode/src/cli/cmd/run/footer.question.tsx:50 > void | Promise<
      - packages/opencode/src/cli/cmd/run/footer.question.tsx:536 > Waiting for question event... <
      - packages/opencode/src/cli/cmd/run/footer.question.tsx:485 <textarea id="run-direct-footer-question-custom" width="100%" minHeight={1} maxHeight={4} wrapMode="word" placeholder="Type your own answer" placeholderColor={…
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.subagent.tsx:182` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/run/footer.subagent.tsx:182  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "No subagent activity yet"
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.subagent.tsx:182 > No subagent activity yet <
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/run/footer.view.tsx:76` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/run/footer.view.tsx:76  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "void | Promise" | user-facing string is hardcoded: "Press Ctrl-c again to exit"
    evidence:
      - packages/opencode/src/cli/cmd/run/footer.view.tsx:76 > void | Promise<
      - packages/opencode/src/cli/cmd/run/footer.view.tsx:77 > void | Promise<
      - packages/opencode/src/cli/cmd/run/footer.view.tsx:78 > void | Promise<
      - packages/opencode/src/cli/cmd/run/footer.view.tsx:582 > Press Ctrl-c again to exit <
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/tui/context/kv.tsx:38` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/tui/context/kv.tsx:38  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "Filesystem.readJson"
    evidence:
      - packages/opencode/src/cli/cmd/tui/context/kv.tsx:38 > Filesystem.readJson<
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/tui/context/local.tsx:124` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/tui/context/local.tsx:124  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "override: Record"
    evidence:
      - packages/opencode/src/cli/cmd/tui/context/local.tsx:124 > override: Record<
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/tui/context/sync.tsx:53` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/tui/context/sync.tsx:53  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "provider_next: ProviderListResponse
      console_state: ConsoleState
      prov"
    evidence:
      - packages/opencode/src/cli/cmd/tui/context/sync.tsx:53 > provider_next: ProviderListResponse console_state: ConsoleState provider_auth: Record<
    repro: nocowboy audit full --report
- `packages/opencode/src/cli/cmd/tui/context/theme.tsx:83` `i18n/hardcoded-string` (hypothesis) — UX i18n
  packages/opencode/src/cli/cmd/tui/context/theme.tsx:83  INFO  hypothesis
    rule: typescript/i18n/hardcoded-string@1.0.0 (deterministic)
    message: user-facing string is hardcoded: "theme: Omit"
    evidence:
      - packages/opencode/src/cli/cmd/tui/context/theme.tsx:83 > theme: Omit<
    repro: nocowboy audit full --report
- … 205 more deterministic finding(s)

### Semantic findings (hypothesis until verified)

Not run: no model agent was injected, so copywriting and visual hierarchy are uncontrolled.

### State screenshots (loading / empty / error)

- `loading`: [unchecked] no screenshot artifact was supplied; capture the state and attach it
- `empty`: [unchecked] no screenshot artifact was supplied; capture the state and attach it
- `error`: [unchecked] no screenshot artifact was supplied; capture the state and attach it

### Requires attestation (manual, never auto-clean)

0/6 control(s) attested; 6 unchecked.

- `screen-reader-walkthrough` [unchecked] WCAG 2.2 2.4.6, 4.1.2 — screen-reader walkthrough (NVDA/VoiceOver) of the primary flows
  reason: no attestation: witness, date and reference are required
- `keyboard-only-walkthrough` [unchecked] WCAG 2.2 2.1.1, 2.4.3 — keyboard-only walkthrough of the primary flows
  reason: no attestation: witness, date and reference are required
- `expert-ux-review` [unchecked] UX — expert UX review of copy, hierarchy and interaction consistency
  reason: no attestation: witness, date and reference are required
- `real-device-touch` [unchecked] WCAG 2.2 2.5.8, 1.3.4 — touch and orientation check on a real phone and tablet
  reason: no attestation: witness, date and reference are required
- `zoom-200-visual` [unchecked] WCAG 2.2 1.4.4, 1.4.10 — visual check at 200% zoom without loss of content or function
  reason: no attestation: witness, date and reference are required
- `screenshot-review` [unchecked] UX states — review of the attached loading/empty/error screenshots
  reason: no attestation: witness, date and reference are required

### Unchecked zones

- `ui/copy-unclear`: semantic pass not run: no model agent was injected
- `ui/hierarchy-weak`: semantic pass not run: no model agent was injected
- `ui/state-flow-gap`: semantic pass not run: no model agent was injected
- `ui/destructive-flow-risk`: semantic pass not run: no model agent was injected
- `ui/i18n-flow-gap`: semantic pass not run: no model agent was injected
- `comment:packages/opencode/src/cli/cmd/tui/context/theme.tsx`: unterminated comment from line 513: the source after it is not scanned
- `comment:packages/ui/src/components/tool-error-card.stories.tsx`: unterminated comment from line 31: the source after it is not scanned
- `comment:packages/ui/src/theme/context.tsx`: unterminated comment from line 25: the source after it is not scanned
- `screenshot:loading`: no screenshot artifact was supplied; capture the state and attach it
- `screenshot:empty`: no screenshot artifact was supplied; capture the state and attach it
- `screenshot:error`: no screenshot artifact was supplied; capture the state and attach it
- `manual:screen-reader-walkthrough`: no attestation: witness, date and reference are required
- `manual:keyboard-only-walkthrough`: no attestation: witness, date and reference are required
- `manual:expert-ux-review`: no attestation: witness, date and reference are required
- `manual:real-device-touch`: no attestation: witness, date and reference are required
- `manual:zoom-200-visual`: no attestation: witness, date and reference are required
- `manual:screenshot-review`: no attestation: witness, date and reference are required

Blocking (clean-corpus FP=0, proven by tests): a11y/img-alt-missing, a11y/form-control-label-missing, a11y/positive-tabindex, a11y/contrast-insufficient, a11y/interactive-no-role, a11y/click-no-keyboard, a11y/viewport-zoom-disabled

## Security

21 finding(s) across 14 categories (13 checked, 0 empty, 1 manual); 6 unchecked area(s).

| category | status | checks | corpus | files | findings | confirmed | gate |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `authentication` | checked | 5 | 2 | 89 | 0 | 0 | blocking |
| `authorization` | checked | 3 | 2 | 617 | 0 | 0 | advisory |
| `session` | checked | 8 | 2 | 153 | 1 | 0 | blocking |
| `input` | checked | 14 | 4 | 572 | 8 | 8 | blocking |
| `ssrf` | checked | 3 | 2 | 59 | 4 | 0 | blocking |
| `crypto` | checked | 7 | 2 | 222 | 5 | 0 | blocking |
| `api-abuse` | checked | 13 | 2 | 329 | 0 | 0 | advisory |
| `business-logic` | checked | 3 | 2 | 181 | 0 | 0 | advisory |
| `files` | checked | 3 | 2 | 31 | 2 | 0 | advisory |
| `cloud-infra` | checked | 11 | 10 | 157 | 1 | 0 | blocking |
| `data-protection` | checked | 1 | 2 | 352 | 0 | 0 | advisory |
| `observability` | checked | 3 | 2 | 1070 | 0 | 0 | blocking |
| `config` | checked | 19 | 2 | 197 | 0 | 0 | blocking |
| `threat-model` | manual | 0 | 0 | 0 | 0 | 0 | advisory |

Unchecked areas (not auto-checked):
- `unchecked/dns-rebinding` — DNS rebinding and egress: requires runtime name resolution; source cannot prove the resolved address
- `unchecked/kms-policy` — KMS/Vault policy: the deployed key policy is not in the repository
- `unchecked/backup-restore` — Backup and restore drill: an operational drill, not a source fact
- `unchecked/container-runtime-profile` — Effective seccomp/capabilities: depends on the container runtime profile
- `unchecked/upload-content-scanning` — Upload content scanning: the scanner verdict is produced by an external service
- `unchecked/observability-admin` — Observability admin bind: the devops observability adapter does not evaluate Prometheus/Grafana bind addresses

Attestation required (manual, not auto-checked):
- `manual/mfa` — MFA enrollment and enforcement: ASVS V6.4: the deployed identity provider decides enrollment
- `manual/csrf-policy` — CSRF policy for the whole app: ASVS V7.1: framework-wide middleware and SameSite policy
- `manual/crypto-at-rest` — KMS policy effectiveness: ASVS V11.2: the devops s3 rule covers at-rest flags; key policy effectiveness is outside the source
- `manual/crypto-key-rotation` — Key management and rotation: ASVS V11.3: rotation is an operational control
- `manual/data-retention` — PII retention and deletion: ASVS V14.2: retention periods are a policy decision
- `manual/data-masking` — PII masking in backups and exports: ASVS V14.3: masking covers stores the audit cannot read
- `manual/observability-audit-integrity` — Tamper-proof audit log: ASVS V16.1: WORM storage and log shipping are deployment controls
- `manual/observability-alerting` — Alert routing and on-call: ASVS V16.3: the devops prometheus rule covers alerting-rule presence; routing and escalation are operational
- `manual/cloud-iam-review` — Cloud IAM review: ASVS V13.1: effective permissions are evaluated in the account
- `manual/threat-model-signoff` — Threat model sign-off (STRIDE, trust boundaries, auth flows): ASVS V15.1: a human reviews the model and attack surface

Blocking (clean-corpus FP=0, proven by tests): `security/auth-weak-password-hash`, `security/jwt-alg-none`, `security/sql-injection`, `security/ssrf-metadata-endpoint`, `security/weak-crypto-algorithm`, `security/tls-verification-disabled`, `security/iam-wildcard`, `security/public-storage-bucket`, `security/stack-trace-exposure`, `security/default-credentials`, `security/debug-mode-enabled`, `language/typescript/ts-unsafe-html-sink`, `language/typescript/ts-dynamic-eval`, `language/typescript/ts-hardcoded-secret`, `language/python/py-pickle-load`, `language/python/py-unsafe-yaml-load`, `language/python/py-dynamic-eval`, `language/python/py-subprocess-shell-true`

## API

    api: 3/6 style(s) checked, 2470 file(s), 126 finding(s)
      coverage:
        graphql [empty] 0 file(s), 0 finding(s)
        grpc [checked] 3 file(s), 5 finding(s)
        openapi-baseline [unchecked] 1 file(s), 0 finding(s) (no baseline spec in the same directory)
        rest [checked] 5 file(s), 120 finding(s)
        trpc [empty] 0 file(s), 0 finding(s)
        webhooks [empty] 0 file(s), 0 finding(s)
        websocket [checked] 1 file(s), 1 finding(s)
      findings (126):
        packages/sdk/openapi.json:194  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /global/health
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:233  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /global/event
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:260  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /global/config
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:331  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - POST /global/dispose
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:441  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /event
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:485  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /config
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:590  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /config/warnings
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:590  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /config/warnings
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:651  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /config/providers
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:651  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /config/providers
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:766  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /experimental/console/orgs
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:853  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - POST /experimental/console/switch
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1041  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /experimental/worktree
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1286  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /experimental/worktree/diff
            - response schema is an array or contains one
            - parameters: directory, workspace, base
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1352  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /experimental/worktree/diff/summary
            - response schema is an array or contains one
            - parameters: directory, workspace, base
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1488  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /experimental/session
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1625  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /experimental/resource
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1673  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /find
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1673  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /find
            - response schema is an array or contains one
            - parameters: directory, workspace, pattern
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1789  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /find/file
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1873  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /find/symbol
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1873  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /find/symbol
            - response schema is an array or contains one
            - parameters: directory, workspace, query
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1929  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /file
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1929  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /file
            - response schema is an array or contains one
            - parameters: directory, workspace, path
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:1985  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /file/content
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2037  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /file/status
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2037  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /file/status
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2085  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - POST /instance/dispose
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2130  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /path
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2174  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /vcs
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2218  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /vcs/status
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2218  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /vcs/status
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2266  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /vcs/diff
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2266  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /vcs/diff
            - response schema is an array or contains one
            - parameters: directory, workspace, mode
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2323  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /vcs/diff/raw
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2445  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /command
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2445  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /command
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2493  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /agent
            - responses contains no error status
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2493  WARNING  hypothesis
          rule: any/api/rest-missing-pagination@1.0.0 (deterministic)
          message: collection endpoint has no pagination parameter
          evidence:
            - GET /agent
            - response schema is an array or contains one
            - parameters: directory, workspace
          repro: nocowboy audit api-db
        packages/sdk/openapi.json:2541  WARNING  hypothesis
          rule: any/api/rest-error-shape@1.0.0 (deterministic)
          message: operation declares no 4xx/5xx response
          evidence:
            - GET /skill
            - responses contains no error status
          repro: nocowboy audit api-db
        … 86 more finding(s)
      unchecked (detected, no adapter):
        json-rpc (6 file(s)): detected API surface with no adapter
      blocking (clean-fixture FP=0, proven by tests): api/openapi-missing-schema, api/breaking-change, api/graphql-field-without-auth, api/route-without-auth, api/webhook-unverified

## Database

    db: 4/7 engine(s) checked, 2470 file(s), 24 finding(s), 16 table(s), 21 migration(s)
      coverage:
        activerecord [empty] 0 file(s), 0 finding(s)
        backup-restore [manual] 0 file(s), 0 finding(s) (attestation required)
        drizzle [checked] 33 file(s), 3 finding(s)
        ef [empty] 0 file(s), 0 finding(s)
        gorm [checked] 0 file(s), 0 finding(s)
        migration-plan [manual] 0 file(s), 0 finding(s) (attestation required)
        pool [checked] 2 file(s), 0 finding(s)
        prisma [empty] 0 file(s), 0 finding(s)
        retention [manual] 0 file(s), 0 finding(s) (attestation required)
        schema-drift [checked] 21 file(s), 0 finding(s)
        soft-delete [empty] 0 file(s), 0 finding(s)
        sql [checked] 21 file(s), 21 finding(s)
        sqlalchemy [checked] 0 file(s), 0 finding(s)
      findings (24):
        packages/opencode/migration/20260127222353_familiar_lady_ursula/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 13 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260227213759_add_session_workspace_id/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 2 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260228203230_blue_harpoon/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 2 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260303231226_add_workspace_fields/migration.sql:5  CRITICAL  hypothesis
          rule: sql/db/destructive-migration@1.0.0 (deterministic)
          message: destructive migration statement: ALTER TABLE `WORKSPACE`
          evidence:
            - ALTER TABLE `workspace` DROP COLUMN `config`;
          repro: nocowboy audit api-db
        packages/opencode/migration/20260303231226_add_workspace_fields/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 5 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260309230000_move_org_to_state/migration.sql:3  CRITICAL  hypothesis
          rule: sql/db/destructive-migration@1.0.0 (deterministic)
          message: destructive migration statement: ALTER TABLE `ACCOUNT`
          evidence:
            - ALTER TABLE `account` DROP COLUMN `selected_org_id`;
          repro: nocowboy audit api-db
        packages/opencode/migration/20260309230000_move_org_to_state/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 3 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260312043431_session_message_cursor/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 4 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260323234822_events/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 2 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260410174513_workspace-name/migration.sql:14  CRITICAL  hypothesis
          rule: sql/db/destructive-migration@1.0.0 (deterministic)
          message: destructive migration statement: DROP TABLE
          evidence:
            - DROP TABLE `workspace`;--> statement-breakpoint
          repro: nocowboy audit api-db
        packages/opencode/migration/20260410174513_workspace-name/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 4 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260413175956_chief_energizer/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 4 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260423070820_add_icon_url_override/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 2 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260427172553_slow_nightmare/migration.sql:17  CRITICAL  hypothesis
          rule: sql/db/destructive-migration@1.0.0 (deterministic)
          message: destructive migration statement: DROP TABLE
          evidence:
            - DROP TABLE `session_entry`;
          repro: nocowboy audit api-db
        packages/opencode/migration/20260427172553_slow_nightmare/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 8 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260501142318_next_venus/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 2 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260510033149_session_usage/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 6 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260624010000_memory_fts/migration.sql:1  WARNING  hypothesis
          rule: sql/db/migration-without-transaction@1.0.0 (deterministic)
          message: migration runs multiple DDL statements without a transaction
          evidence:
            - 11 DDL statement(s)
            - no BEGIN/START TRANSACTION + COMMIT/ROLLBACK pair
          repro: nocowboy audit api-db
        packages/opencode/migration/20260228203230_blue_harpoon/migration.sql:13  WARNING  hypothesis
          rule: sql/db/missing-index@1.0.0 (deterministic)
          message: foreign key account_state.active_account_id has no index
          evidence:
            - account_state(active_account_id) -> account.id
            - no primary-key or leading index on the column
          repro: nocowboy audit api-db
        packages/opencode/migration/20260323234822_events/migration.sql:6  WARNING  hypothesis
          rule: sql/db/missing-index@1.0.0 (deterministic)
          message: foreign key event.aggregate_id has no index
          evidence:
            - event(aggregate_id) -> event_sequence.aggregate_id
            - no primary-key or leading index on the column
          repro: nocowboy audit api-db
        packages/opencode/migration/20260410174513_workspace-name/migration.sql:2  WARNING  hypothesis
          rule: sql/db/missing-index@1.0.0 (deterministic)
          message: foreign key workspace.project_id has no index
          evidence:
            - workspace(project_id) -> project.id
            - no primary-key or leading index on the column
          repro: nocowboy audit api-db
        packages/opencode/src/storage/session-usage-backfill.ts:32  WARNING  hypothesis
          rule: typescript/db/n-plus-one@1.0.0 (deterministic)
          message: query inside a loop (drizzle) makes one round trip per iteration
          evidence:
            - loop: for ((let cursor: SessionID | undefined, page = 1; ; page++))
            - query: db
          repro: nocowboy audit api-db
        packages/opencode/src/storage/session-usage-backfill.ts:128  WARNING  hypothesis
          rule: typescript/db/n-plus-one@1.0.0 (deterministic)
          message: query inside a loop (drizzle) makes one round trip per iteration
          evidence:
            - loop: for ((const migration of migrations))
            - query: db
          repro: nocowboy audit api-db
        packages/opencode/src/worktree/index.ts:358  WARNING  hypothesis
          rule: typescript/db/n-plus-one@1.0.0 (deterministic)
          message: query inside a loop (drizzle) makes one round trip per iteration
          evidence:
            - loop: .forEach(
            - query: db.select
          repro: nocowboy audit api-db
      attestation required (manual, not auto-checked):
        retention: data-retention policy and purge job (attestation)
        backup-restore: backup and restore drill, verified restore point (attestation)
        migration-plan: production migration/rollback plan reviewed (attestation)
      blocking (clean-fixture FP=0, proven by tests): db/destructive-migration, db/missing-index, db/weak-isolation, db/raw-sql, db/schema-drift, db/missing-transaction, db/migration-without-rollback, db/unbounded-connection-pool

## Self re-exports (namespace convention)

201 namespace re-export(s) in 201 file(s). This is the accepted `export * as X from "."` convention: it is not an inter-module cycle and cannot block a merge.

- `packages/core/src/aisdk.ts`
- `packages/core/src/auth.ts`
- `packages/core/src/catalog.ts`
- `packages/core/src/cross-spawn-spawner.ts`
- `packages/core/src/event.ts`
- `packages/core/src/global.ts`
- `packages/core/src/location.ts`
- `packages/core/src/model.ts`
- `packages/core/src/models.ts`
- `packages/core/src/nocowboy/db-preflight.ts`
- `packages/core/src/npm-config.ts`
- `packages/core/src/npm.ts`
- `packages/core/src/plugin.ts`
- `packages/core/src/plugin/boot.ts`
- `packages/core/src/plugin/layer-map.example.ts`
- `packages/core/src/process.ts`
- `packages/core/src/provider.ts`
- `packages/core/src/session-event.ts`
- `packages/core/src/session-message-updater.ts`
- `packages/core/src/session-message.ts`
- `packages/core/src/session.ts`
- `packages/core/src/tool-output.ts`
- `packages/core/src/util/log.ts`
- `packages/core/src/v2-schema.ts`
- `packages/llm/src/protocols/anthropic-messages.ts`
- `packages/llm/src/protocols/bedrock-converse.ts`
- `packages/llm/src/protocols/bedrock-event-stream.ts`
- `packages/llm/src/protocols/gemini.ts`
- `packages/llm/src/protocols/openai-chat.ts`
- `packages/llm/src/protocols/openai-compatible-chat.ts`
- `packages/llm/src/protocols/openai-responses.ts`
- `packages/llm/src/protocols/shared.ts`
- `packages/llm/src/protocols/utils/bedrock-auth.ts`
- `packages/llm/src/protocols/utils/bedrock-cache.ts`
- `packages/llm/src/protocols/utils/bedrock-media.ts`
- `packages/llm/src/protocols/utils/gemini-tool-schema.ts`
- `packages/llm/src/protocols/utils/lifecycle.ts`
- `packages/llm/src/protocols/utils/openai-options.ts`
- `packages/llm/src/protocols/utils/tool-stream.ts`
- `packages/llm/src/provider.ts`
- … 161 more

1 further self reference(s) could not be classified as a re-export or an import and are coverage only.

## Confirmed findings

- `packages/llm/src/route/transport/http.ts:1` **graph/import-cycles** — import cycle across 3 file(s): packages/llm/src/route/transport/http.ts -> packages/llm/src/route/transport/index.ts -> packages/llm/src/route/transport/http.ts
- `packages/nocowboy-indexing/src/indexing/interfaces/manager.ts:1` **graph/import-cycles** — import cycle across 2 file(s): packages/nocowboy-indexing/src/indexing/interfaces/manager.ts -> packages/nocowboy-indexing/src/indexing/interfaces/telemetry.ts -> packages/nocowboy-indexing/src/indexing/interfaces/manager.ts
- `packages/nutausik/src/mcp/index.ts:1` **graph/import-cycles** — import cycle across 2 file(s): packages/nutausik/src/mcp/index.ts -> packages/nutausik/src/mcp/tools.ts -> packages/nutausik/src/mcp/index.ts
- `packages/opencode/src/config/agent.ts:1` **graph/import-cycles** — import cycle across 8 file(s): packages/opencode/src/config/agent.ts -> packages/opencode/src/config/config.ts -> packages/opencode/src/config/agent.ts
- `packages/opencode/src/nocowboy/audit/registry.ts:1` **graph/import-cycles** — import cycle across 3 file(s): packages/opencode/src/nocowboy/audit/registry.ts -> packages/opencode/src/nocowboy/audit/rules/duplication.ts -> packages/opencode/src/nocowboy/audit/registry.ts
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx:1` **graph/import-cycles** — import cycle across 2 file(s): packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx -> packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-provider.tsx -> packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx
- `packages/opencode/src/nocowboy/commands.ts:1` **graph/import-cycles** — import cycle across 3 file(s): packages/opencode/src/nocowboy/commands.ts -> packages/opencode/src/nocowboy/help-command.ts -> packages/opencode/src/nocowboy/help.ts -> packages/opencode/src/nocowboy/commands.ts
- `packages/opencode/src/nocowboy/knowledge-graph/index.ts:1` **graph/import-cycles** — import cycle across 3 file(s): packages/opencode/src/nocowboy/knowledge-graph/index.ts -> packages/opencode/src/nocowboy/knowledge-graph/summary.ts -> packages/opencode/src/nocowboy/knowledge-graph/layers.ts -> packages/opencode/src/nocowboy/knowledge-graph/index.ts
- `packages/opencode/src/provider/provider.ts:1` **graph/import-cycles** — import cycle across 2 file(s): packages/opencode/src/provider/provider.ts -> packages/opencode/src/provider/transform.ts -> packages/opencode/src/provider/provider.ts
- `packages/opencode/src/session/message-v2.ts:1` **graph/import-cycles** — import cycle across 2 file(s): packages/opencode/src/session/message-v2.ts -> packages/opencode/src/session/session.sql.ts -> packages/opencode/src/session/message-v2.ts
- `packages/opencode/src/session/run-state.ts:1` **graph/import-cycles** — import cycle across 2 file(s): packages/opencode/src/session/run-state.ts -> packages/opencode/src/session/session.ts -> packages/opencode/src/session/run-state.ts
- `packages/plugin/src/facade.ts:1` **graph/import-cycles** — import cycle across 2 file(s): packages/plugin/src/facade.ts -> packages/plugin/src/index.ts -> packages/plugin/src/facade.ts
- `packages/ui/src/components/markdown-stream.ts:1` **graph/import-cycles** — import cycle across 2 file(s): packages/ui/src/components/markdown-stream.ts -> packages/ui/src/nocowboy/markdown-stable-blocks.ts -> packages/ui/src/components/markdown-stream.ts
- `packages/ui/src/nocowboy/markdown-mermaid-actions.tsx:1` **graph/import-cycles** — import cycle across 2 file(s): packages/ui/src/nocowboy/markdown-mermaid-actions.tsx -> packages/ui/src/nocowboy/markdown-mermaid.ts -> packages/ui/src/nocowboy/markdown-mermaid-actions.tsx
- `packages/app/src/components/approvals-tray.tsx:1` **graph/layer-violations** — UI layer imports API layer: packages/app/src/components/approvals-tray.tsx -> packages/app/src/api/types.ts
- `packages/app/src/components/status-pill.tsx:1` **graph/layer-violations** — UI layer imports API layer: packages/app/src/components/status-pill.tsx -> packages/app/src/api/types.ts
- `packages/opencode/src/cli/cmd/tui/util/transcript.ts:1` **graph/layer-violations** — UI layer imports Data layer: packages/opencode/src/cli/cmd/tui/util/transcript.ts -> packages/opencode/src/cli/cmd/tui/util/model.ts
- `packages/core/src/models-snapshot.js:1` **language/typescript/ts-suppress-type-checking** — type checking is suppressed for the next line or the whole file
- `packages/core/test/plugin/provider-cloudflare-ai-gateway.test.ts:124` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/core/test/plugin/provider-cloudflare-workers-ai.test.ts:183` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/core/test/plugin/provider-gateway.test.ts:52` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/core/test/plugin/provider-gitlab.test.ts:101` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/core/test/plugin/provider-nocowboy.test.ts:105` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/core/test/plugin/provider-opencode.test.ts:116` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/auth-options.types.ts:24` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/exports.test.ts:40` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/provider/bedrock-converse.test.ts:58` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/provider/cloudflare.test.ts:27` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/provider/gigachat.test.ts:14` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/provider/openai-chat.test.ts:61` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/provider/openai-compatible-chat.test.ts:19` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/provider/openai-responses.test.ts:182` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/provider/openrouter.test.ts:11` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/llm/test/tool.types.ts:7` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/nocowboy-indexing/test/nocowboy/indexing/config-manager.test.ts:90` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/nocowboy-indexing/test/nocowboy/indexing/embedders/kilo.test.ts:23` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/specs/v2/api.ts:1` **language/typescript/ts-suppress-type-checking** — type checking is suppressed for the next line or the whole file
- `packages/opencode/src/cli/cmd/debug/agent.ts:109` **language/typescript/ts-dynamic-eval** — dynamic evaluation executes arbitrary code from string input
- `packages/opencode/test/account/service.test.ts:196` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/config/config.test.ts:631` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/codex-auth-refresh.test.ts:108` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/codex-refresh-user-agent.test.ts:32` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/indexing-auth.test.ts:11` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/indexing-dialog-state.test.ts:73` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/indexing-startup.test.ts:66` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/mcp-migrator.test.ts:83` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/model-cache-effect.test.ts:51` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/multi-instance-rss.test.ts:13` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/nocowboy-loader-auth.test.ts:166` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/read-notebook.test.ts:54` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/server/config-overlay.test.ts:159` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/session-compaction-cap.test.ts:236` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/session-export/agent.test.ts:12` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/session-prompt-compaction-safety.test.ts:231` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/session-prompt-permission-refresh.test.ts:224` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/session-prompt-queue.test.ts:598` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/sessions/remote-ws.test.ts:263` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/tool-task-model.test.ts:87` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/web-access-tailnet.test.ts:684` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- `packages/opencode/test/nocowboy/web-push.test.ts:392` **language/typescript/ts-hardcoded-secret** — credential literal is committed to the repository
- … 170 more confirmed finding(s)

## Hypothesis findings

2163 finding(s) need evidence before they can gate a merge. Top rules:

- `graph/dead-exports`: 723
- `asset/markdown-stale-reference`: 315
- `asset/css-magic-spacing`: 303
- `graph/self-reexport`: 202
- `graph/unreachable-symbols`: 168
- `api/rest-error-shape`: 84
- `asset/css-unused-selector`: 59
- `asset/css-hardcoded-color`: 55
- `asset/css-undefined-token`: 50
- `rise/cli-escape-injection`: 35
- `api/rest-missing-pagination`: 34
- `asset/css-z-index`: 26
- `asset/markdown-broken-link`: 22
- `asset/css-important`: 20
- `db/migration-without-transaction`: 14

## Unchecked zones

Unchecked zones: **3**
- asset:backlog (excluded): backlog (138 file(s))
- asset:fixture (excluded): fixture (220 file(s))
- asset:svg (svg): no-detector (1230 file(s))

## Baseline and shrink

| detector | before | after | fixed | new | unseen | budget |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `graph` | 917 | 917 | 2 | 0 | 7 | 917 / 1224 OK |
| `workflow` | 949 | 949 | 21 | 643 | 7 | 949 / 1285 OK |
| `boundary` | 4 | 4 | 0 | 0 | 3 | 4 / 4 OK |

### graph

- Entries: 917; fixed since the reference: 2; notes annotated: yes
- Age: median 4d, unknown 0
- Top rules:
  - `graph/dead-exports`: 729 — fix: remove the export or wire it into a real consumer
  - `graph/unreachable-symbols`: 171 — fix: delete the symbol or register the dynamic entry point
  - `graph/import-cycles`: 14 — fix: split the lowest edge of the cycle
  - `graph/layer-violations`: 3 — fix: move the module or invert the dependency
- Fixed ids (first 40):
  - `af_2ec528298d6267899730769b8e634daf` `graph/dead-exports` packages/app/src/state/timeline.ts
  - `af_6ca3a258ebc9df71d828ff085b261206` `graph/dead-exports` packages/app/src/state/timeline.ts

### workflow

- Entries: 949; fixed since the reference: 21; notes annotated: yes
- Age: median 4d, unknown 0
- Top rules:
  - `graph/dead-exports`: 707 — fix: remove the export or wire it into a real consumer
  - `graph/unreachable-symbols`: 157 — fix: delete the symbol or register the dynamic entry point
  - `language/typescript/ts-hardcoded-secret`: 58 — fix: move the fixture literal to an allowlisted path; never accept a real secret
  - `graph/import-cycles`: 14 — fix: split the lowest edge of the cycle
  - `language/typescript/ts-unsafe-html-sink`: 7 — fix: use the sanitizer API or prove the sink is trusted
- Fixed ids (first 40):
  - `af_0f745a09eb24a8a3584ff1c13afebd49` `graph/dead-exports` packages/opencode/src/nocowboy/audit/cache.ts
  - `af_2ec528298d6267899730769b8e634daf` `graph/dead-exports` packages/app/src/state/timeline.ts
  - `af_338f9abd3c6a6a6a290f9d1b48553bcd` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_36ca080343ff5c968144c305f68bdfab` `graph/dead-exports` packages/opencode/src/nocowboy/tool/worktree.ts
  - `af_5d533be5a4e80b619369afe03d0ad114` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_5ff178d8ec79dcb97f966b072156ace8` `graph/dead-exports` packages/opencode/src/nocowboy/memory-adapter.ts
  - `af_61e3a18962c67ba1790f1dd525d2eb93` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_6ca3a258ebc9df71d828ff085b261206` `graph/dead-exports` packages/app/src/state/timeline.ts
  - `af_782474e044dfb82ebd58b29393bd40a9` `graph/dead-exports` packages/opencode/src/nocowboy/audit/finding.ts
  - `af_88a7d8559f6355836ab20884f852dc44` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_895e8cededdc00e4bedda2ec6690f0ac` `graph/dead-exports` packages/opencode/src/nocowboy/audit/cache.ts
  - `af_96d2e1beca265cf14c2e733aed98ed89` `graph/dead-exports` packages/opencode/src/nocowboy/audit/rules/graph.ts
  - `af_9dd7e672584f560650e2dafda37e72b3` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_9f7f0769a81c9891fcb3fb2d4708a55b` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_a0efcc6d5a25fe8c7d24cbc62c34d8f7` `graph/dead-exports` packages/opencode/src/nocowboy/process-tree.ts
  - `af_abfb76d4b14f400fc692f972ac265493` `graph/dead-exports` packages/opencode/src/nocowboy/audit/finding.ts
  - `af_b71aeb03dd05e54e9ba0a4c4f32c36df` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_c2cb05f359cf9f4ef2247fa742265a44` `graph/dead-exports` packages/opencode/src/nocowboy/audit/rules/graph.ts
  - `af_cc6f05d6986e06b17c3260ca271e029a` `graph/dead-exports` packages/opencode/src/nocowboy/roadmap/archive.ts
  - `af_da8b26593905d6e4eb93786b8e32bb00` `graph/dead-exports` packages/opencode/src/nocowboy/audit/verify/verifier.ts
  - `af_f92a68af9b90e1b13f164c838bc757e4` `graph/dead-exports` packages/opencode/src/nocowboy/audit/verify/verifier.ts

### boundary

- Entries: 4; fixed since the reference: 0; notes annotated: yes
- Age: median 4d, unknown 0
- Top rules:
  - `boundary/unvalidated-input`: 4 — fix: validate at the trust boundary; allowlist only with an owner and expiry

## Precision (clean corpus)

Corpus: 52 case(s) — 27 confirmed, 0 false; result: OK

| rule | hits | confirmed | false | FP rate | posture |
| --- | ---: | ---: | ---: | ---: | --- |
| `boundary/unvalidated-input` | 2 | 2 | 0 | 0.0% | blocking |
| `code-quality/flaky-test` | 1 | 1 | 0 | 0.0% | blocking |
| `code-quality/magic-number` | 1 | 1 | 0 | 0.0% | coverage |
| `code-quality/stale-todo` | 1 | 1 | 0 | 0.0% | coverage |
| `contract/command-registry` | 1 | 1 | 0 | 0.0% | blocking |
| `contract/go-handler-not-registered` | 1 | 1 | 0 | 0.0% | blocking |
| `contract/python-route-without-schema` | 1 | 1 | 0 | 0.0% | blocking |
| `contract/tool-permission` | 1 | 1 | 0 | 0.0% | blocking |
| `language/go/go-ignored-error` | 1 | 1 | 0 | 0.0% | blocking |
| `language/go/go-panic` | 1 | 1 | 0 | 0.0% | blocking |
| `language/python/py-dynamic-eval` | 1 | 1 | 0 | 0.0% | blocking |
| `language/python/py-pickle-load` | 1 | 1 | 0 | 0.0% | blocking |
| `language/python/py-subprocess-shell-true` | 1 | 1 | 0 | 0.0% | blocking |
| `language/python/py-unsafe-yaml-load` | 1 | 1 | 0 | 0.0% | blocking |
| `language/shell/sh-chmod-777` | 1 | 1 | 0 | 0.0% | blocking |
| `language/shell/sh-curl-pipe-shell` | 1 | 1 | 0 | 0.0% | blocking |
| `language/shell/sh-eval-downloaded` | 1 | 1 | 0 | 0.0% | blocking |
| `language/shell/sh-publish-without-errexit` | 1 | 1 | 0 | 0.0% | blocking |
| `language/shell/sh-rm-rf-unquoted-variable` | 1 | 1 | 0 | 0.0% | blocking |
| `language/typescript/ts-dynamic-eval` | 1 | 1 | 0 | 0.0% | blocking |
| `language/typescript/ts-hardcoded-secret` | 1 | 1 | 0 | 0.0% | blocking |
| `language/typescript/ts-unsafe-html-sink` | 1 | 1 | 0 | 0.0% | blocking |
| `quality-ratchet/as-any` | 1 | 1 | 0 | 0.0% | coverage |
| `quality-ratchet/empty-catch-uncommented` | 1 | 1 | 0 | 0.0% | blocking |
| `quality-ratchet/timer-without-clear` | 1 | 1 | 0 | 0.0% | coverage |
| `structure/file-length` | 1 | 1 | 0 | 0.0% | coverage |

## Adversarial verification

- Confirmed findings: 85
- Confirmed findings with a verdict: 0
- Confirmed findings without a verdict: 85
- Classification: confirmed **0**, hypothesis **1989**, unchecked **85**
- not run: no independent verifier attestation was supplied (pass --attestations <file>); 85 confirmed finding(s) have no independent verdict

Confirmed findings with no verdict (85):
- `packages/llm/src/route/transport/http.ts:1` **graph/import-cycles** — `af_ac00f84b24b9bc8f43d11e57f15970ae`
- `packages/nocowboy-indexing/src/indexing/interfaces/manager.ts:1` **graph/import-cycles** — `af_be02b0a56beb21f6ec905def19b19745`
- `packages/nutausik/src/mcp/index.ts:1` **graph/import-cycles** — `af_490df57fae8867d4b9952fb89a45fea4`
- `packages/opencode/src/config/agent.ts:1` **graph/import-cycles** — `af_75c7e8c23143107e90cf9cf56847cb8b`
- `packages/opencode/src/nocowboy/audit/registry.ts:1` **graph/import-cycles** — `af_27343b3a2af3f2b9ed90b3cd0c40495f`
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/dialog-model.tsx:1` **graph/import-cycles** — `af_b8e3268a30f3e8d2a2d9a9004a0d2be7`
- `packages/opencode/src/nocowboy/commands.ts:1` **graph/import-cycles** — `af_8b07db8fcc9b9d8c99f79cb828bc703c`
- `packages/opencode/src/nocowboy/knowledge-graph/index.ts:1` **graph/import-cycles** — `af_c64f94c58166e871bc65d07efbc6463d`
- `packages/opencode/src/provider/provider.ts:1` **graph/import-cycles** — `af_a5105a14946bcf8cd5b4819e70333258`
- `packages/opencode/src/session/message-v2.ts:1` **graph/import-cycles** — `af_35d26294448769fe0dfb0b4b6a6e7baf`
- `packages/opencode/src/session/run-state.ts:1` **graph/import-cycles** — `af_5b6c0d1ed243c95f0547bd72877f02f5`
- `packages/plugin/src/facade.ts:1` **graph/import-cycles** — `af_68d3e899752c92cbbdbc91142cbc1b4c`
- `packages/ui/src/components/markdown-stream.ts:1` **graph/import-cycles** — `af_7525b2f0cae41848b3c8a744290679f1`
- `packages/ui/src/nocowboy/markdown-mermaid-actions.tsx:1` **graph/import-cycles** — `af_4f47a815b267af69dae8f7f5e5337f05`
- `packages/app/src/components/approvals-tray.tsx:1` **graph/layer-violations** — `af_6ab75e19a73268efe305fe11bed8490f`
- `packages/app/src/components/status-pill.tsx:1` **graph/layer-violations** — `af_845af03ec913274ad256d27497cfca7d`
- `packages/opencode/src/cli/cmd/tui/util/transcript.ts:1` **graph/layer-violations** — `af_494a2caf87249d4289c2906c5e6f8d9b`
- `packages/core/src/models-snapshot.js:1` **language/typescript/ts-suppress-type-checking** — `af_827ab7b59f54e95a30e0eea1bc8b537b`
- `packages/core/test/plugin/provider-cloudflare-ai-gateway.test.ts:124` **language/typescript/ts-hardcoded-secret** — `af_bf133fe6845b37ce00206844c99844da`
- `packages/core/test/plugin/provider-cloudflare-workers-ai.test.ts:183` **language/typescript/ts-hardcoded-secret** — `af_8cf41c6f8051ebd559461527010eb13e`
- `packages/core/test/plugin/provider-gateway.test.ts:52` **language/typescript/ts-hardcoded-secret** — `af_4dba41eaed1712c9c9043d0061d8c340`
- `packages/core/test/plugin/provider-gitlab.test.ts:101` **language/typescript/ts-hardcoded-secret** — `af_ba6be31c1b23faf83fe5de5507e2957e`
- `packages/core/test/plugin/provider-nocowboy.test.ts:105` **language/typescript/ts-hardcoded-secret** — `af_9d7a57c48429bf356d2b23e8a40a34b6`
- `packages/core/test/plugin/provider-opencode.test.ts:116` **language/typescript/ts-hardcoded-secret** — `af_ad61c94146f77d917366eff4c4e87cb5`
- `packages/llm/test/auth-options.types.ts:24` **language/typescript/ts-hardcoded-secret** — `af_5391f6748b862d1a16ac1f26b3e6f6cd`
- `packages/llm/test/exports.test.ts:40` **language/typescript/ts-hardcoded-secret** — `af_68824065db678aa1a50090b38e6cb5d6`
- `packages/llm/test/provider/bedrock-converse.test.ts:58` **language/typescript/ts-hardcoded-secret** — `af_794280aa318b0d19fda12e279b805e62`
- `packages/llm/test/provider/cloudflare.test.ts:27` **language/typescript/ts-hardcoded-secret** — `af_cf7fb955f681ed39dcb936f1f412ec90`
- `packages/llm/test/provider/gigachat.test.ts:14` **language/typescript/ts-hardcoded-secret** — `af_3ad76245f3f0138415503cf47be72d85`
- `packages/llm/test/provider/openai-chat.test.ts:61` **language/typescript/ts-hardcoded-secret** — `af_05f9890cebf09996c7e85349077e9dfc`
- `packages/llm/test/provider/openai-compatible-chat.test.ts:19` **language/typescript/ts-hardcoded-secret** — `af_4cbdd84f4a550e095c045af6b8aff139`
- `packages/llm/test/provider/openai-responses.test.ts:182` **language/typescript/ts-hardcoded-secret** — `af_526a6341e84329582ec967658442bd41`
- `packages/llm/test/provider/openrouter.test.ts:11` **language/typescript/ts-hardcoded-secret** — `af_b1b7c737f9289ec7686980d82ba65e04`
- `packages/llm/test/tool.types.ts:7` **language/typescript/ts-hardcoded-secret** — `af_b7624d3296574771a4516bacc1b9905e`
- `packages/nocowboy-indexing/test/nocowboy/indexing/config-manager.test.ts:90` **language/typescript/ts-hardcoded-secret** — `af_52bc44e091a36e367c5bc0dd89ed60eb`
- `packages/nocowboy-indexing/test/nocowboy/indexing/embedders/kilo.test.ts:23` **language/typescript/ts-hardcoded-secret** — `af_94ffff2f459085a157ccaeefc573685a`
- `packages/opencode/specs/v2/api.ts:1` **language/typescript/ts-suppress-type-checking** — `af_251209cda2623425c00599d8da8d8c54`
- `packages/opencode/src/cli/cmd/debug/agent.ts:109` **language/typescript/ts-dynamic-eval** — `af_f86fec4a31321d62ab615f31eb11865e`
- `packages/opencode/test/account/service.test.ts:196` **language/typescript/ts-hardcoded-secret** — `af_cf73d572bfa9df9e99973f8ae8dcf410`
- `packages/opencode/test/config/config.test.ts:631` **language/typescript/ts-hardcoded-secret** — `af_2332ee97b7723db444978b322d24a98b`
- `packages/opencode/test/nocowboy/codex-auth-refresh.test.ts:108` **language/typescript/ts-hardcoded-secret** — `af_ea222a867d5644b8902a84e9fe9f94eb`
- `packages/opencode/test/nocowboy/codex-refresh-user-agent.test.ts:32` **language/typescript/ts-hardcoded-secret** — `af_869baf891eea7ac7a9ae21a2dc40bd6a`
- `packages/opencode/test/nocowboy/indexing-auth.test.ts:11` **language/typescript/ts-hardcoded-secret** — `af_d98515695cdf322927cf7e0a4d8e4fe2`
- `packages/opencode/test/nocowboy/indexing-dialog-state.test.ts:73` **language/typescript/ts-hardcoded-secret** — `af_d10f8ed71b5be281661d1d652417ed97`
- `packages/opencode/test/nocowboy/indexing-startup.test.ts:66` **language/typescript/ts-hardcoded-secret** — `af_15ffc6cffe401bc4b760cac9c412531a`
- `packages/opencode/test/nocowboy/mcp-migrator.test.ts:83` **language/typescript/ts-hardcoded-secret** — `af_58419774553e0bd3bff9f8bf674f5b73`
- `packages/opencode/test/nocowboy/model-cache-effect.test.ts:51` **language/typescript/ts-hardcoded-secret** — `af_8d4898036da210729771afc97ab09131`
- `packages/opencode/test/nocowboy/multi-instance-rss.test.ts:13` **language/typescript/ts-hardcoded-secret** — `af_2de5c4d274ffa4626a8db570664a84e6`
- `packages/opencode/test/nocowboy/nocowboy-loader-auth.test.ts:166` **language/typescript/ts-hardcoded-secret** — `af_56b3e876f47ae118bd52cf896cb80d7c`
- `packages/opencode/test/nocowboy/read-notebook.test.ts:54` **language/typescript/ts-hardcoded-secret** — `af_e1c879b1863fdb7a95eb34c97d2d434f`
- `packages/opencode/test/nocowboy/server/config-overlay.test.ts:159` **language/typescript/ts-hardcoded-secret** — `af_b5783ebe803625c52981a3cf2dfabd72`
- `packages/opencode/test/nocowboy/session-compaction-cap.test.ts:236` **language/typescript/ts-hardcoded-secret** — `af_8c7c071811013c135110ed1620a5f3c2`
- `packages/opencode/test/nocowboy/session-export/agent.test.ts:12` **language/typescript/ts-hardcoded-secret** — `af_dabe2c2755f27921c3942917e4cb5e79`
- `packages/opencode/test/nocowboy/session-prompt-compaction-safety.test.ts:231` **language/typescript/ts-hardcoded-secret** — `af_2dc9089dc46bf5b6a4f1681f42588da0`
- `packages/opencode/test/nocowboy/session-prompt-permission-refresh.test.ts:224` **language/typescript/ts-hardcoded-secret** — `af_f1b8213b74a6ff11e052d713c7b91f26`
- `packages/opencode/test/nocowboy/session-prompt-queue.test.ts:598` **language/typescript/ts-hardcoded-secret** — `af_c13acd1c68b16498596dd6d6bb390be5`
- `packages/opencode/test/nocowboy/sessions/remote-ws.test.ts:263` **language/typescript/ts-hardcoded-secret** — `af_f13433d3c93adbbcf7ba7c43361acf80`
- `packages/opencode/test/nocowboy/tool-task-model.test.ts:87` **language/typescript/ts-hardcoded-secret** — `af_e9d451687a524ed27e4417c5072844f7`
- `packages/opencode/test/nocowboy/web-access-tailnet.test.ts:684` **language/typescript/ts-hardcoded-secret** — `af_d29898f47dce17550d03066fcb64bb32`
- `packages/opencode/test/nocowboy/web-push.test.ts:392` **language/typescript/ts-hardcoded-secret** — `af_0b0644d49bd2a5e4ad5a0a3dfa8e2c1b`
- … 25 more confirmed finding(s) without a verdict

## Cost and latency

| measure | value |
| --- | ---: |
| source files in scope | 3241 |
| graph files | 3228 |
| files with structured AST | 3224 |
| detector families | 3 |
| baseline entries compared | 1870 |
| clean-corpus cases | 52 |
| findings | 2393 |
| agent cells | 0 |
| agent spend (USD) | 0.0000 |
| cache hits | 0 |

Measured wall-clock latency is deliberately not rendered: it differs between identical runs and would break the byte-for-byte guarantee. The runner's own log carries the timings.

## Reproduction

```sh
nocowboy audit project-report --date 2026-11-11 --no-native-gates
```

The report is deterministic for the same version and `--date` over the same tree: it reads no clock, no locale and no local seen-state, and it records no HEAD, so the bytes do not change merely because the artifact itself was committed.
Provenance comes from git history: the artifact is committed alongside the tree it describes.
