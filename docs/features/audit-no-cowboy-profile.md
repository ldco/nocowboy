# NoCowboy project profile (dogfooding)

> The audit knows the harness's own stack: a ProjectProfile that composes the
> artifact profiles of this repository, names its stack conventions, and runs
> the repository's own gates. It is not a StackPack and not a second audit — it
> reuses the security, legal, devops, RISE, database and language domains.

## Why

NoCowboy is written on NoCowboy. `audit full`, the release report and the merge
gate already run on this tree, but the audit only saw TypeScript files: it did
not know that `packages/opencode` is a SolidJS TUI, `packages/nutausik` is an
MCP service on SQLite, `packages/nocowboy-indexing` drives tree-sitter/Qdrant,
and `packages/nocowboy-telemetry` is an OpenTelemetry surface. Without that
composition the dogfooding was partial and the harness never graded itself
against its own conventions or its own gates.

A ProjectProfile is the missing layer: **detection + artifact composition +
conventions + native gates**. A StackPack describes a framework; a ProjectProfile
describes this repository.

## Detection

`detectNoCowboyProject` activates on any of:

- a strong marker: `nocowboy.json`, `packages/opencode`, `packages/nutausik`,
  `packages/ui`;
- both weak Bun+Turbo markers: `bun.lock` (or `bun.lockb`) and `turbo.json`.

The evidence strings are printed in the report (`bun.lock`, `nocowboy.json`,
`packages/nutausik`, `packages/opencode`, `packages/ui`, `turbo.json` on this
repository). A plain TypeScript project is not detected and every artifact is
`empty`, never "clean".

## Artifact composition

| Artifact | Packages | Checks |
| --- | --- | --- |
| `cli-tui` | `packages/opencode` | reused `rise/cli-secret-in-argv`, `rise/cli-secret-in-log`, `rise/cli-escape-injection`; new `nocowboy/solid-props-destructure`, `nocowboy/effect-string-failure` |
| `mcp-service` | `packages/nutausik` | reused `rise/mcp-tool-without-schema`, `contract/tool-permission`, `db/migration-without-transaction`, `db/missing-index`, `db/destructive-migration`; new `nocowboy/effect-string-failure` |
| `library-sdk` | `packages/plugin`, `packages/sdk` | reused `quality-ratchet/empty-catch-uncommented`, `quality-ratchet/process-exit`; new `nocowboy/effect-string-failure` |
| `web-ui` | `packages/app`, `packages/ui` | reused `rise/web-cookie-insecure`, `rise/web-csrf-missing`, `rise/web-csp-absent`; new `nocowboy/solid-props-destructure` |
| `indexing` | `packages/nocowboy-indexing`, `packages/indexing` | new `nocowboy/tree-sitter-parser-per-file` |
| `telemetry` | `packages/nocowboy-telemetry`, `packages/telemetry` | new `nocowboy/otel-pii-attribute`, `nocowboy/otel-batch-processor-unbounded` |

An artifact whose package is absent is `empty`. An artifact whose package is
present but whose check did not execute is `unchecked` with the reason printed;
it is never reported as clean.

## Conventions and rules

| Convention | Source | Checks |
| --- | --- | --- |
| Bun / TypeScript | reused | `language/typescript/*`, `quality-ratchet/as-any`, `quality-ratchet/non-null-assertion`, `rise/undeclared-dependency` |
| SolidJS reactivity | new | `nocowboy/solid-props-destructure` |
| Effect error/resource/layer | reused + new | `nocowboy/effect-string-failure`, `quality-ratchet/floating-promise`, `quality-ratchet/unawaited-async-call` |
| MCP tool schema/permissions | reused | `rise/mcp-tool-without-schema`, `contract/tool-permission` |
| SQLite migrations/transactions | reused | `db/migration-without-transaction`, `db/missing-index`, `db/destructive-migration` |
| tree-sitter/Qdrant resource limits | new | `nocowboy/tree-sitter-parser-per-file` |
| OTel PII/retention | new | `nocowboy/otel-pii-attribute`, `nocowboy/otel-batch-processor-unbounded` |
| CLI/TUI escape injection/secrets | reused | `rise/cli-escape-injection`, `rise/cli-secret-in-log`, `rise/cli-secret-in-argv` |

The five new rules are registered in `CORE_RULES` in one delimited append block
(`registry.ts`) as hypothesis emitters. They cover real gaps only:

- `nocowboy/solid-props-destructure` — `const { x } = props` in `.tsx` severs the
  reactive getter. `.tsx`-only so a plain `props` variable is untouched.
- `nocowboy/effect-string-failure` — `Effect.fail/die("...")` has no typed error
  contract, so `catchTag` cannot inspect it.
- `nocowboy/tree-sitter-parser-per-file` — `new Parser()`/`Parser.init()` inside a
  loop over files. A loop over languages is the cache and does not fire.
- `nocowboy/otel-pii-attribute` — a span attribute key carries PII
  (`user.email`, `prompt`, `authorization`, tokens, …).
- `nocowboy/otel-batch-processor-unbounded` — `BatchSpanProcessor` without
  `maxQueueSize` / `maxExportBatchSize` / `exportTimeoutMillis` /
  `scheduledDelayMillis`.

Every detector reads a code mask, so a comment or a string literal cannot fire a
rule.

## Native gates

`NOCOWBOY_NATIVE_GATES` runs the repository's own commands through an injected
runner. It never rewrites a command and never fabricates a run:

| Gate | Command |
| --- | --- |
| `typecheck` | `bun turbo typecheck` |
| `quality-ratchet` | `bun run scripts/quality-ratchet.ts` |
| `audit-ci` | `bun run scripts/audit-ci.ts` |
| `verify-roadmap` | `bun run scripts/verify-roadmap.ts --all` |
| `docs-check` | `bun run docs:check` |
| `perf-check` | `bun run perf:check` |

Per-package test gates are discovered from every `packages/*/package.json`:
`bun run test` in the package directory. A package without a `test` script is
`unchecked` with `no test script in <dir>/package.json`.

Bounded execution:

- per gate: 20-minute process timeout (`GATE_TIMEOUT_MS`);
- the whole gate pass: a 45-minute budget (`GATE_BUDGET_MS`), after which the
  remaining gates are `unchecked` with `gate budget exhausted`;
- unavailable command/binary/script: `unchecked` with the exact reason, never run;
- non-zero exit: a `confirmed` finding `nocowboy/native-gate-failed` with the
  command, the exit code and up to five parsed failure lines as evidence;
- gate output is redacted before it reaches the committed report: a token-shaped
  string (`sk-…`, `ghp_…`, `Bearer …`, a 40+ hex digest) becomes `<redacted>`.

Tests inject a fake `GateRunner`; the real slow gates are never executed from a
unit test.

## Report integration

`runAuditWorkflow` accepts `nocowboy: true` (or an object with an injected gate
runner). The full and release report default workflows set it, so:

- `docs/audit/<date>-audit.md` and `docs/releases/<version>-audit.md` both carry
  `## NoCowboy profile` (one renderer, so the artifacts cannot drift);
- the run summary names the profile (`- nocowboy profile: …`);
- the profile findings join the run findings, so a failing gate is a confirmed
  finding with evidence, not a footnote;
- release acceptance therefore references the self-audit.

The detector pass stays deterministic. Gate outcomes are the commands' own exit
codes for that run and are labelled as such in the section.

## Code map

- `packages/opencode/src/nocowboy/audit/stacks/profiles/nocowboy.ts` — detection,
  artifact composition, conventions, five gap detectors, native gate runner,
  report section.
- `packages/opencode/src/nocowboy/audit/registry.ts` — one append block registers
  `NOCOWBOY_RULES` before the language packs.
- `packages/opencode/src/nocowboy/audit/workflow.ts` — opt-in profile pass; its
  findings join the run.
- `packages/opencode/src/nocowboy/audit/{full-report,release-report}.ts` — the
  full/release workflows enable the profile; the shared renderer prints it.
- `packages/opencode/test/nocowboy/audit/nocowboy-profile.test.ts` — detection,
  bad/good cases per artifact, gate parsing, report integration.

## AC → evidence

| AC | Evidence |
| --- | --- |
| 1. Detected and active on this repository | `nocowboy-profile.test.ts` › `detects the NoCowboy repository and composes every artifact`, `does not claim a plain TypeScript project`; real tree prints `Detected: yes — bun.lock, nocowboy.json, packages/nutausik, packages/opencode, packages/ui, turbo.json` |
| 2. CLI/TUI, MCP, library/SDK, web UI covered with bad/good cases | `artifact checks: bad and good cases` — `CLI/TUI`, `MCP service`, `library/SDK`, `web UI`, plus `SolidJS`, `Effect`, `indexing`, `telemetry` (8 tests) |
| 3. Gates executed and parsed; a failure is a finding with evidence | `native gates` — failing gate → `confirmed` `nocowboy/native-gate-failed` with `error TS2322` evidence; passing → no finding; unavailable/missing script → `unchecked` without spawning; `per-package tests are discovered from the workspace manifests` |
| 4. Self-audit in the full report and release acceptance | `the release report references the NoCowboy profile section`, `the full docs/audit artifact carries the NoCowboy profile section`; real section recorded below |
| 5. Clean cases FP=0; unsupported artefact unchecked | bad/good pairs assert silence on the good case; `an artifact package with no executable check is unchecked, not clean`; real-tree findings are 17 hypothesis / 0 confirmed |

## Commands and recorded results

```
cd packages/opencode && bun run typecheck
cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
```

For this change:

- `bun run typecheck` — clean (exit 0).
- `bun run script/test-runner.ts nocowboy/audit` — `59 files | 59 passed | 0 failed | 0 flaky`.
- `bun turbo typecheck` — passed (14 tasks).
- `bun run scripts/quality-ratchet.ts` — `✅ quality ratchet passed`.
- `bun run scripts/audit-ci.ts` — `PASS — no new confirmed finding`.
- `bun run docs:check` — `✅ Generated docs are in sync`.

## Real-tree posture (FP proof)

The profile on this repository:

- detects 6 artifacts, all `checked`;
- native gates: `typecheck`, `quality-ratchet`, `audit-ci`, `docs-check` passed;
  `verify-roadmap` and `perf-check` were not executed in the recorded evidence
  run (dry run) and are reported `unchecked` with that reason, never as passes;
- `mcp-service` DB checks are listed under "Checks not executed" because
  `packages/nutausik` keeps its SQL inline in TypeScript and has no SQL/ORM file
  for the database adapter — honest coverage, not a silent pass;
- 17 findings, **all hypothesis, 0 confirmed**:
  - `nocowboy/effect-string-failure` ×7 (`Effect.die("...")` invariant messages);
  - `nocowboy/otel-batch-processor-unbounded` ×1 (`packages/core/src/effect/observability.ts`);
  - `rise/cli-escape-injection` ×9 (terminal writes of error/content strings).

No new rule is baselined. The rules that would fire as confirmed on this tree
were removed rather than accepted: `as-any` is already owned by the code-quality
domain, and the contract permission findings are suppressed by the existing
`CONTRACT_ALLOWLIST` (each entry is a written decision, not a mute button).

## Posture

The profile is advisory in the merge gate and opt-in (full/release reports only):
it adds cost (the repository's own gates) and its new rules are hypothesis
posture until a shared clean-corpus case proves zero false positives. It never
rewrites a gate, never fabricates a run and never reports an unsupported
artifact as clean.
