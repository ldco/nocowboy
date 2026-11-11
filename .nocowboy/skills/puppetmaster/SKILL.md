---
name: puppetmaster
description: "PuppetMaster 4 project conventions (A–G rulebook), native gates and the static audit profile."
when: "When working in a PuppetMaster 4 checkout, when a PM4 gate fails, or when auditing a PM4 project."
metadata:
  category: NoCowboy
---
# PuppetMaster 4 project skill

PuppetMaster 4 is the primary downstream project. NoCowboy supports it with a
static project profile, not with an MCP server or a daemon.

## Authoritative sources — read, do not copy

1. `docs/contributing/pm4-style-rules.md` — the A–G rulebook. It is the only
   rulebook. The audit maps each letter to a shipped check; it never caches or
   re-words the rules.
2. `AGENTS.md` — the project's own instructions at the repository root.

If a rule here disagrees with those files, those files win.

## Native gates are the source of truth

Run and parse the project's own gates; do not reimplement them:

```
pnpm run check
pnpm run lint
pnpm run validate:pm4
pnpm run validate:ui
pnpm run validate:deps
pnpm run test:security
pnpm run test:budgets
```

Gate execution is opt-in: `pnpm run` is spawned only through
`runAuditWorkflow({ puppetmaster: true })`, `runPuppetMasterAudit({ runGates:
true })` or `nocowboy audit project-audit --report --puppetmaster`. The automatic RISE
scan and the merge gate never run a PM4 gate, and the report has no PM4 section
unless the flag is on.

A gate the manifest does not declare is `unchecked`, not a pass. A gate that
did not run (missing binary, abort, deadline) is `unchecked` with the reason,
never a finding. Only a gate that actually ran and exited non-zero is a
finding with the command and the real output tail.

## Profile and RISE

- Profile module: `packages/opencode/src/nocowboy/audit/stacks/profiles/puppetmaster.ts`.
- The A–G rulebook is linked to the RISE architecture domain
  (`audit-domain-rise-architecture`); web controls stay a profile check, not a
  universal pillar.
- Capacitor is opt-in. Its config literals (`appId`, `webDir`,
  `server.androidScheme: https`, `server.allowMixedContent: false`) are checked;
  cookies/session/service-worker parity, plugin permissions, deep links, secure
  storage and store signing stay `unchecked` until a native artifact proves them.

## No MCP

A PM4 checkout needs no `puppetmaster` MCP entry: the old server is a dead
shell. `config.example.jsonc` shows the supported configuration. A declared
`puppetmaster` MCP server is a confirmed audit finding (`pm4/mcp-entry`).
