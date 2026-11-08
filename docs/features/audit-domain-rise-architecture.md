# RISE architecture audit domain

> Tool-agnostic architecture contract (`R`, `I`, `S`, `E`, `KISS`, `ZERO-BC`,
> honest `SOLID`) with artifact profiles. Web controls are a profile check, not
> a definition of `S`.

## Why

RISE was born in PuppetMaster4, a web product: its `S` pillar was expressed as
CSRF, cookies, CSP/HSTS and 152-ФЗ. That is correct for a website and wrong as a
universal harness contract — NoCowboy is a CLI/TUI and an MCP service. This
domain rewrites RISE as a contract over **properties** and moves every
stack-specific mechanism into an artifact profile.

## Pillars (universal)

| Pillar | Property | Implemented checks |
| --- | --- | --- |
| `R` — Reliable | deterministic, fail-closed, recoverable, idempotent, atomic | `quality-ratchet/empty-catch-uncommented`, `quality-ratchet/process-exit`, `quality-ratchet/unawaited-async-call`, `quality-ratchet/floating-promise`, `rise/non-idempotent-retry` |
| `I` — Intuitive / Lazy DX | predictable, one owner, config-as-data, canonical primitives | `rise/config-as-data`, `code-quality/stale-todo`, `code-quality/magic-number` |
| `S` — Secure | trust boundaries, least privilege, validation, encoding, secrets, supply chain | `quality-ratchet/as-any`, `quality-ratchet/non-null-assertion`, `quality-ratchet/raw-child-process`, `language/typescript/ts-suppress-type-checking`, `language/typescript/ts-hardcoded-secret`, `boundary/unvalidated-input` |
| `E` — Efficient | measured budgets, no wasted work, no overengineering | `structure/file-length`, `structure/function-length`, `structure/cyclomatic-complexity`, `duplication/normalized-ast`, `rise/layout-waste` |
| `KISS` | native first, minimum deps, no invented abstraction | `rise/undeclared-dependency`, `deps/unused`, `graph/dead-exports` |
| `ZERO-BC` | remove, never bridge | `rise/bc-alias` |
| `SOLID` (honest) | SRP/ISP/DIP yes; OCP deliberately no; LSP via contracts | `structure/file-length`, `structure/function-length`, `graph/layer-violations`, `graph/import-cycles` |

A pillar is `checked` only when at least one of its checks executed. `project`
checks (graph, duplication, unused dependency) need a repository root; in an
in-memory scan they are named `unchecked`, never treated as clean.

### Deliberate exclusions

- `SOLID/OCP` — zero-BC forbids extension points kept for superseded behaviour.
- `SOLID/LSP` — proven by runtime contracts and review, not textually.

## Artifact profiles

| Profile | Status | Checks |
| --- | --- | --- |
| `web` | implemented | `rise/web-cookie-insecure`, `rise/web-csrf-missing`, `rise/web-csp-absent`, reused `api/cors-wildcard-credentials` |
| `puppetmaster` | implemented | `pm4/gate-failed`, `pm4/mcp-entry`, `pm4/capacitor-insecure`; native gates, stack packs, A–G rulebook, see [`audit-puppetmaster-profile.md`](audit-puppetmaster-profile.md) |
| `cli` | implemented | `rise/cli-secret-in-argv`, `rise/cli-secret-in-log`, `rise/cli-escape-injection` |
| `mcp` | implemented | `rise/mcp-tool-without-schema`, reused `contract/tool-permission` |
| `library` | scaffold (`unchecked`) | declared intent: exported-symbol/semver drift, global state, error contracts, supply chain |
| `desktop` | scaffold (`unchecked`) | declared intent: capabilities, webview CSP/IPC, updater signature, packaging, a11y, high-DPI |
| `mobile` | scaffold (`unchecked`) | declared intent: Keychain/Keystore storage, deep links, certificate pinning, WebView bridge, permissions, push, offline, store privacy/152-ФЗ |
| `data` | scaffold (`unchecked`) | declared intent: provenance, PII, model supply chain, prompt injection, eval/drift |
| `embedded` | scaffold (`unchecked`) | declared intent: memory safety, bounded resources, signed updates, recovery image |

Profile rules never appear in a universal pillar check list; the test
`web, CLI and MCP specifics are never presented as universal` proves it.

## PM4 A–G → checks

| PM4 rule | Meaning | Check(s) |
| --- | --- | --- |
| A | one owner / single source of truth | `rise/config-as-data`, `graph/dead-exports` |
| B | configuration is data | `rise/config-as-data` |
| C | no type escape hatches | `quality-ratchet/as-any`, `quality-ratchet/non-null-assertion`, `language/typescript/ts-suppress-type-checking` |
| D | validate at the trust boundary | `boundary/unvalidated-input`; web instantiation is `web-csrf-missing`, `web-cookie-insecure`, `web-csp-absent` |
| E | size and complexity budgets | `structure/file-length`, `structure/function-length`, `structure/cyclomatic-complexity` |
| F | no duplicated logic | `duplication/normalized-ast` |
| G | dependency direction and declared deps | `graph/import-cycles`, `graph/layer-violations`, `rise/undeclared-dependency` |

## Code map

- `packages/opencode/src/nocowboy/audit/rules/architecture/`
  - `types.ts` — pillar/profile vocabulary and coverage shapes.
  - `catalog.ts` — `RISE_PILLARS`, `RISE_RULES`, rule ids.
  - `detectors.ts` — the four universal gap detectors plus idempotency.
  - `scan.ts` — `analyzeRiseFiles` (in-memory) and `runRiseAudit` (project).
  - `report.ts` — per-pillar + per-profile report section.
  - `finding.ts` — shared finding construction.
- `packages/opencode/src/nocowboy/audit/stacks/profiles/` — one module per profile.
- `packages/opencode/src/nocowboy/audit/precision/corpus/rise/` — clean/defect corpus (JSON + loader).
- `packages/opencode/src/nocowboy/audit/semantic/prompts/rise.md` — semantic architecture-review prompt.
- `packages/opencode/src/nocowboy/audit/registry.ts` — single append block registers `RISE_RULES` before the language packs.

## AC → evidence

| AC | Evidence |
| --- | --- |
| 1. Every RISE pillar and KISS has universal checks and corpus cases | `rise.test.ts` › `every pillar names checks and existing corpus cases`, `every pillar has both a clean and a defect case`, and the per-pillar `describe("per-pillar evidence")` block (7 tests) |
| 2. Web and CLI/TUI+MCP implemented; the rest explicit scaffolds | `rise.test.ts` › `web, CLI and MCP corpus cases are checked profiles`, `library, desktop, mobile, data and embedded are explicit scaffolds reporting unchecked`; corpus cases `rise-profile-{web,cli,mcp}-{clean,defect}` |
| 3. PM4 A–G mapped; web specifics not universal | table above; `rise.test.ts` › `web, CLI and MCP specifics are never presented as universal`, `every defect expectation belongs to its pillar or its profile` |
| 4. Applies to any project; report covers pillars and profile | `rise.test.ts` › `a project with no artifact profile leaves every profile empty` (`runRiseAudit` on a generic temp project), `the section renders pillars, profiles and the advisory posture` |
| 5. Clean cases FP=0; "compliant" never emitted without a check; per-pillar + zero-BC tests | `clean cases produce no findings (FP=0)`, `an empty file set never reports a completed check`, `a checked pillar always names at least one executed check`, `zero-BC: a retained alias is reported and a single shape is clean`, `real-tree posture: every RISE finding in the production source tree is hypothesis-only` |

## Commands

```
cd packages/opencode && bun run typecheck
cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
```

Recorded result for this change:

- `bun run typecheck` — clean (exit 0, no output).
- `bun run script/test-runner.ts nocowboy/audit` — `55 files | 55 passed | 0 failed | 0 flaky`.

## Real-tree posture (FP proof)

The domain is not wired into the merge gate, and no RISE rule is in the
blocking policy. The new rules that produce findings on this repository are
`hypothesis`-only, as required (`rise.test.ts` › `real-tree posture: every RISE
finding in the production source tree is hypothesis-only`; the full-tree probe
that produced the counts below is recorded in this document):

- `rise/bc-alias` — 24 hypotheses. It reads authored comments and exported
  `*Legacy`/`*Deprecated`/`*Compat` names; a comment that mentions compatibility
  may describe an accepted migration rather than a retained bridge, so the
  verdict is a hypothesis. Machine-generated paths (`**/gen/**`,
  `*.gen.ts`) are excluded.
- `rise/undeclared-dependency` — 13 hypotheses. Manifest and workspace
  resolution is text-based; a dynamically loaded optional plugin or a workspace
  script can look undeclared. Non-production files (`*.stories.*`, `*.spec.*`,
  `*.test.*`) and impossible package names (`$`-suffixed transform data) are
  skipped.
- `rise/cli-escape-injection` — 32 hypotheses (already hypothesis by design).

Rules that produce no finding on this tree (FP=0 by silence):
`rise/config-as-data`, `rise/layout-waste`, `rise/non-idempotent-retry`,
`rise/web-cookie-insecure`, `rise/web-csrf-missing`, `rise/web-csp-absent`,
`rise/cli-secret-in-argv`, `rise/mcp-tool-without-schema`.

Two FP classes were removed rather than baselined:

- `rise/mcp-tool-without-schema` now checks the code mask, so a comment, a
  string literal and a `function registerTool(` declaration cannot look like a
  tool registration.
- `rise/cli-secret-in-log` checks the code mask, so the word "token" inside a
  log message is not a leaked secret; only a secret *identifier* passed to the
  logger fires.

## Posture

RISE is advisory. A RISE rule may gate a merge only after a clean-corpus case
proves zero false positives; no rule in this domain is in the blocking policy
yet, and the report says so explicitly.
