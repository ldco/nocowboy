# Contract drift — tools, events, permissions, roadmap verify

RENAR rule 2: code is not the source of truth — when code and contract
disagree, the contract wins, and the disagreement must be visible. This
feature adds the deterministic detectors for the contracts the harness keeps.
It is the cheapest class of findings with direct impact on real bugs, because
each one is a registry entry or a proof directive that stopped matching the
tree.

```
packages/opencode/src/nocowboy/audit/
  rules/contract.ts        rule metadata + detectors + runContractAudit
  contract/
    files.ts               tree walker, module resolution, text-file policy
    text.ts                balanced regions, top-level splitting, line lookup
    typescript.ts          tool / permission / event / command / skill adapter
    roadmap.ts             verify-directive adapter (done + merged items)
    python.ts              FastAPI body-schema adapter
    go.ts                  http.ResponseWriter handler/registration adapter
    manifests.ts           local-path reference adapter for every manifest
    allowlist.ts           reviewed exceptions with mandatory justification
scripts/contract-audit.ts  runner: exit 1 on a critical/error finding
```

`runContractAudit(root, { allowlist? })` walks the tree once, builds facts with
the adapters and emits the unified `AuditFinding`. Rules are registered in
`CORE_RULES` (language `any`, append-only; they sit before the language-pack
tail because the packs are the catalog tail by contract).

## Rules

| rule id | severity | finding |
|---|---|---|
| `contract/tool-permission` | critical / error / warning | tool with no permission entry; permission with no tool; `Tool.define` without an `execute` handler |
| `contract/event-subscriber` | warning | event published with no in-repo subscriber; subscriber for an event nothing publishes |
| `contract/command-registry` | error / warning | command/skill registry entry whose file is missing; file the registry never imports |
| `contract/roadmap-verify` | critical / error | done/merged item with no runnable verify; verify directive naming a missing path or command |
| `contract/python-route-without-schema` | warning | FastAPI POST/PUT/PATCH handler with no body model |
| `contract/go-handler-not-registered` | warning | `http.ResponseWriter` handler no routing call names |
| `contract/manifest-missing-local-target` | error | manifest local reference that resolves to nothing |

A rule family covers several defects; the stable id stays distinct because the
`symbol` encodes the direction (`beta:permission`, `beta:handler`,
`session.idle:emit`, `session.ghost:subscriber`, `feature:empty-verify`).

The roadmap rules are the 2026-11-06 guard: four items were promoted to `done`
with `verify: []`, so nothing could fail. `contract/roadmap-verify` uses
the same `runnableVerifyCount` gate as the roadmap verifier, and the fixture
`test/nocowboy/audit/contract/fixtures/roadmap/incident-2026-11-06` reproduces
that incident exactly (merged item, empty verify, caught as critical).

## Adapters, not language-specific rules

The TypeScript registry adapter is one adapter, not the model. Every rule
consumes facts; another language adds an adapter under `audit/contract/` and
reuses the same detectors.

- **TypeScript** — `Tool.define`, the permission `Schema.Struct`, bus
  `BusEvent.define`/`Bus.publish`/`Bus.subscribe`, `commands = [...]` with its
  transitive import graph (static and dynamic, including the `@/` aliases), and
  `BUILTIN_SKILLS`.
- **Python** — every dotted route decorator (`@router.post`, `@app.put`, …).
  A body method counts as schema-validated when a handler parameter is
  annotated with a non-primitive body type; `Query`/`Path`/`Header`/`Depends`
  and primitive parameters do not count.
- **Go** — a handler accepts `http.ResponseWriter`; it is registered when its
  identifier appears inside a routing call (`HandleFunc`, `Handle`,
  `HandlerFunc`, `router.GET`, …). Reflection-based registration remains a
  hypothesis, which is why the rule's confidence is conservative.
- **Manifests** — `package.json` (`file:`/`link:`, literal workspace globs),
  `pyproject.toml`/`Cargo.toml` (`path =`), `go.mod` (local `replace`),
  `pom.xml` (`module`, `systemPath`), `build.gradle(.kts)` (`include`),
  `composer.json` (path repositories), `Gemfile` (`path:`), `*.csproj`
  (`ProjectReference`, `HintPath`).

## Unresolved is coverage, not a finding

A scan is structural, never an execution. A dynamic tool id, an event
reference that matches no definition, or a roadmap file that does not parse is
recorded in `coverage.unresolved` / `coverage.parseErrors`. It is never turned
into a guessed finding: a false positive costs more trust than a missed
pattern, and the coverage list keeps the miss visible.

Test and fixture directories are outside the production contract scope: a
throwaway `Tool.define` in a test is not a registry entry. A fixture root
passed directly to the audit has no such path segment, so its files are
scanned.

## Allowlist

`contract/allowlist.ts` holds reviewed exceptions. Every entry names a rule, a
target and a written justification; `validateAllowlist` rejects a missing or
too-short reason and duplicate targets, and `createAllowlist` throws before the
audit runs. The default list covers only events whose consumer is an HTTP SSE
client outside the process and the `external_directory` sandbox permission,
which is not bound to a single tool.

## Running

```
bun scripts/contract-audit.ts        # exit 1 on a critical/error finding
bun run --cwd packages/opencode test nocowboy/audit/contract
```

Fixtures under `packages/opencode/test/nocowboy/audit/contract/fixtures/`
provide a drift and a clean case for every rule. The test suite asserts that
the union of drift fixtures exercises every registered rule, so a rule cannot
ship without a reproducing tree.
