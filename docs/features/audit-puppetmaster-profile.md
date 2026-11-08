# PuppetMaster 4 audit profile

> Roadmap id: `audit-puppetmaster-profile` — status is tracked in `docs/roadmap.json`.
> A budget-light project profile for PuppetMaster 4: detection, native gates,
> stack packs, Capacitor, the A–G rulebook and a link to
> `audit-domain-rise-architecture`. No MCP server and no daemon.

## Why

PuppetMaster 4 is the primary downstream project. The old `puppetmaster` MCP was
a dead shell — its sources were removed, its `compressedRules` drifted from
`AGENTS.md`, and it never started. PM4 already owns authoritative native gates:
`pnpm run check`, `lint`, `validate:pm4`, `validate:ui`, `validate:deps`,
`test:security`, `test:budgets`.

The profile treats those gates as the source of truth. It reads the project's
own rulebook instead of caching a second copy, and it runs no extra process.

## Detection

| Signal | Kind | Evidence |
| --- | --- | --- |
| `src/project/pm.config.ts` | unique marker | PM4 typed project layer |
| `src/lib/config/modules.ts` | unique marker | ModuleManifest (ADR-04) |
| `package.json#name === "puppetmaster-4"` | unique marker | framework repository |
| `svelte.config.*` + `drizzle.config.*` + one of Traefik / Ansible / Capacitor / `android/` / `ios/` | fingerprint | renamed fork without the package name |

A lone `svelte.config.js` is **not** PM4: generic Svelte projects must not
activate the profile. The fingerprint requires the PM4 infrastructure
combination, so a renamed fork is still detected without a false activation.

The profile registers in `RISE_PROFILES`, so `analyzeRiseFiles` activates it
automatically — no extra flag, no MCP.

## Native gates

`planPuppetMasterGates` reads `package.json#scripts` and plans only the scripts
the project declares. `runPuppetMasterGates` executes them through an injectable
`PuppetMasterGateRunner`:

- a declared gate that exits `0` → `pass`;
- a declared gate that exits non-zero → finding `pm4/gate-failed` with the
  command, exit code, real output tail (ANSI-stripped, capped) and the manifest
  line that declares the script. The non-zero exit is read from a typed
  `RunFailedError`, never inferred from a spawn error;
- an undeclared gate → `missing` / unchecked — never a pass, never a finding;
- the gate did not run (missing binary, aborted signal, deadline) → `unchecked`
  with the reason — never a fabricated project defect. The runner throws the
  typed `PuppetMasterGateDidNotRun` for this class; `runPuppetMasterGates` maps
  it to `unchecked`;
- a deadline is enforced with an `AbortController` inside the runner, because
  `Process.run`'s `timeout` only arms the kill escalation after an abort. The
  default is 15 minutes per gate; a timeout is `unchecked`, never `fail`.

**Execution is opt-in.** The automatic RISE scan (`analyzeRiseFiles`) is static
and never runs a gate. `runAuditWorkflow({ puppetmaster: true })`,
`runPuppetMasterAudit({ runGates: true })`, `auditPuppetMaster` and
`nocowboy audit full --report --puppetmaster` are the explicit entry points.
Tests inject the runner; production spawns only `pnpm run <declared script>`.
Nothing else is spawned.

## Report wiring (opt-in)

`runAuditWorkflow` takes an opt-in `puppetmaster` flag. When it is true the
workflow runs the static profile plus the native gates and **joins the findings
into the run** (findings, confirmed/hypothesis sections, ratchet). The report
renderer then prints `## PuppetMaster 4 profile` from `workflow.puppetMaster`.
When the flag is absent the pass does not run, no gate is spawned, and the
section is absent:

- `nocowboy audit full --report --puppetmaster` (or `bun run audit:full-report
  --puppetmaster`) → profile + gates run, findings are part of the report;
- `nocowboy audit full --report` → no PM4 pass, no PM4 section, no process;
- `runMergeGate` / `scripts/audit-ci.ts` call `runAuditWorkflow` without the
  flag, so the merge gate never pays for a PM4 tree walk or gate process.
  `puppetmaster-profile.test.ts` › `the merge gate never runs PM4 native gates`
  proves it with a sentinel script, and `runAuditWorkflow joins PM4 findings
  only with the opt-in flag` proves the default is off.

`buildAuditReport` uses `options.puppetMaster` / `workflow.puppetMaster`; the
`puppetmaster` report option is the release-path passthrough.

## A–G rulebook and the RISE link

`docs/contributing/pm4-style-rules.md` is the only rulebook; `AGENTS.md` stays
the project's instruction file. The profile maps each letter to checks that
already exist — it does not re-implement or cache any rule:

| PM4 rule | Meaning | Checks |
| --- | --- | --- |
| A | one owner / single source of truth | `rise/config-as-data`, `graph/dead-exports` |
| B | configuration is data | `rise/config-as-data` |
| C | no type escape hatches | `quality-ratchet/as-any`, `quality-ratchet/non-null-assertion`, `language/typescript/ts-suppress-type-checking` |
| D | validate at the trust boundary | `boundary/unvalidated-input`, `rise/web-csrf-missing`, `rise/web-cookie-insecure`, `rise/web-csp-absent` |
| E | size and complexity budgets | `structure/file-length`, `structure/function-length`, `structure/cyclomatic-complexity` |
| F | no duplicated logic | `duplication/normalized-ast` |
| G | dependency direction and declared deps | `graph/import-cycles`, `graph/layer-violations`, `rise/undeclared-dependency` |

The report prints `RISE domain: audit-domain-rise-architecture` and the full
mapping. The skill entry is `.nocowboy/skills/puppetmaster/SKILL.md`.

## Stack packs

Declared versions are reported with drift visible:

- Svelte 5 runes, SvelteKit 2, Vite 7, Tailwind 4, Node 26;
- SQLite/libSQL (`@libsql/client`), Drizzle (`drizzle-orm`);
- Postgres (`pg`) as the planned tier;
- Docker, Traefik labels, Ansible, and the opt-in Capacitor shell.

A different major is `drift`; a missing required pack is not silently clean. The
native gates remain authoritative for versions.

## Capacitor (opt-in native shell)

Literal checks are `confirmed`:

- `appId` and `webDir` must be declared — absence is a finding;
- `server.androidScheme` must be `https` — another value is a finding; absence
  is `unchecked` (the Capacitor default is not proven here);
- `server.allowMixedContent` must be `false` — `true` is a finding; absence is
  `unchecked`.

These stay `unchecked`, never clean:

- cookies/session/service-worker parity;
- plugin permissions;
- deep links;
- secure storage (Keychain/Keystore);
- store signing.

When no `android/` or `ios/` file exists the report says `native build=unchecked`
and every native check carries the "not built" reason. A built tree is reported
`built`, but the native checks still require a device/artifact proof.

## No MCP, no daemon

`scanPuppetMasterMcp` parses the project config (`nocowboy.json[c]`,
`.nocowboy/nocowboy.json[c]`) with the shared JSONC reader. The project-level
reader reads the two `.nocowboy` config files explicitly because the general
contract tree excludes `.nocowboy/**`; it never scans the whole directory. A declared
`puppetmaster` server is finding `pm4/mcp-entry`. The shipped
`.nocowboy/skills/puppetmaster/config.example.jsonc` contains no MCP entry.

## Code map

- `packages/opencode/src/nocowboy/audit/stacks/profiles/puppetmaster.ts` — profile definition, project reader, aggregate audit.
- `puppetmaster-detect.ts` — marker/fingerprint detection.
- `puppetmaster-rules.ts` — rule ids, A–G mapping, RISE link.
- `puppetmaster-gate-plan.ts` — manifest script plan.
- `puppetmaster-gates.ts` + `puppetmaster-gate-runner.ts` — outcome mapping, typed did-not-run, real deadline, pnpm runner seam.
- `puppetmaster-capacitor.ts` + `puppetmaster-capacitor-config.ts` + `puppetmaster-capacitor-native.ts` + `puppetmaster-capacitor-types.ts` — config reader, literal checks and honest native checks.
- `puppetmaster-stacks.ts` — stack packs and rulebook presence.
- `puppetmaster-mcp.ts` — retired MCP entry detection.
- `puppetmaster-report.ts` — the `## PuppetMaster 4 profile` section.
- `puppetmaster-types.ts` — shared result shapes (keeps the report/entrypoint acyclic).
- `packages/opencode/src/nocowboy/audit/registry.ts` — one append-only registration block for `PM4_RULES`.
- `packages/opencode/src/nocowboy/audit/workflow.ts` — opt-in `puppetmaster` pass; findings joined into the run.
- `packages/opencode/src/nocowboy/audit/release-report.ts` — `workflow.puppetMaster` → `## PuppetMaster 4 profile`.
- `packages/opencode/src/nocowboy/audit/full-report.ts`, `packages/opencode/src/cli/cmd/audit.ts`, `scripts/audit-full-report.ts` — `--puppetmaster` passthrough.
- `packages/opencode/test/nocowboy/audit/puppetmaster-profile.test.ts` — fixtures and AC evidence.
- `.nocowboy/skills/puppetmaster/` — skill entry and no-MCP config example.

## AC → evidence

| AC | Evidence |
| --- | --- |
| 1. PM4 detected by markers; profile activates automatically | `puppetmaster-profile.test.ts` › `detects the typed project config marker`, `detects the ModuleManifest marker`, `detects the puppetmaster-4 package name`, `detects a renamed fork ...`, `the RISE scan activates the profile automatically` |
| 2. Native gates executed and parsed; a failing gate is a finding with evidence | `plans only declared scripts ...`, `a failing gate becomes a confirmed finding with real evidence` (asserts command, exit code, output tail, ANSI stripping), `a missing gate is unchecked ...`, `the default runner treats a missing binary as did-not-run ...`, `an aborted signal is unchecked ...`, `a real non-zero exit from the default runner becomes fail with parsed evidence`, `a deadline is enforced and maps to unchecked ...`, `the automatic RISE scan is static: it never runs the native gates` |
| 3. A–G applied; RISE domain linked | `every A–G letter maps to registered checks`, `the report links the rulebook to the RISE architecture domain` |
| 4. Capacitor checks; unbuilt native is unchecked | `config literals are checked; native checks are unchecked ...`, `a safe config produces no finding but unbuilt native is still unchecked`, `a missing appId and webDir are confirmed config findings`, `a built native tree is reported built; native checks still need proof` |
| 5. No MCP/daemon; config example has no entry | `a puppetmaster MCP entry is a confirmed finding`, `a config without the entry is clean`, `the shipped PM4 config example declares no puppetmaster MCP entry`, `every planned gate is a pnpm run command ...` |
| 6. Report has the PM4 section; detection and MCP absence are tested | `the PM4 section covers gates, stack packs, Capacitor and RISE`, `renders the PM4 section only when the opt-in flag is on` (`full-report.test.ts`, `release-report.test.ts`), `runAuditWorkflow joins PM4 findings only with the opt-in flag`, `the merge gate never runs PM4 native gates`, `a non-PM4 file set returns no PM4 audit ...` |

## Runbook (recorded result for this change)

```
cd packages/opencode && bun run typecheck
# $ tsgo --noEmit  (exit 0, no output)

cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
# 59 files | 59 passed | 0 failed | 0 flaky | 49.7s

bun scripts/audit-baseline-guard.ts
# audit baseline guard: OK (no entries dropped for files invisible to this tree)
```

## Unchecked list

- No real PM4 checkout was audited here; the gate runner is proven with injected
  outputs plus targeted default-runner probes (missing binary, real exit, abort,
  deadline). The default runner spawns only `pnpm run <declared script>`.
- `--puppetmaster` runs the project's real gates; it is never enabled by the
  merge gate or the default full report. A missing toolchain or timeout is
  `unchecked`, and the section is absent when the flag is off.
- Capacitor native checks (cookies/session/service-worker parity, plugin
  permissions, deep links, secure storage, store signing) are `unchecked` by
  design until a device/artifact proof exists; an unbuilt native tree is never
  reported clean.
- The profile is advisory, like the rest of RISE: `pm4/*` rules are not in the
  blocking policy. They can fire only inside a detected PM4 project, so this
  repository adds no new finding above its baseline.
