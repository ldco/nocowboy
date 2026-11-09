# StackPacks — framework-aware audit

A language pack knows the language. A **StackPack** knows the framework,
runtime and tooling on top of it: how to detect it, which deterministic rules it
adds, which semantic prompt and context recipe it contributes, and which corpus
proves the rules are real. Next.js, SvelteKit and Nuxt are not interchangeable
TypeScript, the same way FastAPI and Starlette are not interchangeable Python.

```
packages/opencode/src/nocowboy/audit/stacks/
  types.ts        StackPack + detection + corpus + prompt contracts
  catalog.ts      default catalogue (P0/P1 matrix) + rule metadata for CORE_RULES
  detect.ts       per-package detection from manifests, config files, conventions
  manifest.ts     dependency parsing for the manifests the audit accepts
  match.ts        shared matcher primitives (offset → line, directive scan)
  conformance.ts  the registration gate (detection, rules, corpus, prompt)
  registry.ts     on-demand loader + conformance gating
  scan.ts         scanStack / runStackAudit (findings + coverage + prompt)
  local.ts        P2 packs under `.nocowboy/audit/stacks/<id>/stack.json`
  report.ts       `## Stack packs` report section
  profiles/       ProjectProfiles (see below) — not packs
  packs/          shipped exemplar packs: nextjs, sveltekit, nuxt
```

## ProjectProfile vs StackPack

These are two different objects and the code keeps them apart.

| | ProjectProfile (`stacks/profiles/`) | StackPack (`stacks/`) |
|---|---|---|
| What | one concrete repository | a reusable language + framework package |
| Scope | detection, composed packs, project conventions, native gates | detection, rules, prompt recipe, corpus |
| Reuse | one per project | many projects share it; one project uses many |
| Examples | PuppetMaster, NoCowboy | Next.js, SvelteKit, Nuxt |
| Native gates | yes (the project's own commands) | no |
| Report | artifact composition + gate outcomes | stack coverage + framework findings |

A profile **composes** packs. A pack never carries a project convention or a
native gate. TypeScript appears in both PuppetMaster and NoCowboy, but the
packs and conventions around it differ.

## Pack contract

`StackPack` carries:

| field | meaning |
|---|---|
| `id`, `title` | stable pack id (`nextjs`) and report title |
| `language` | audit language the rules register under (`typescript`) |
| `frameworks` | framework names the pack covers (`next`, `@sveltejs/kit`) |
| `priority` | `P0` profile-critical, `P1` default catalogue, `P2` local |
| `kind` | `framework`, `library` or `runtime` |
| `detection` | dependency names, config basenames, path conventions |
| `rules` | runnable, path-aware matchers with severity/scope/rationale/fix/examples |
| `semantic` | framework `focus`, `idioms` and `contextRecipe` |
| `corpus` | clean cases (zero findings) and defect cases (exact expected rules) |
| `source`, `version` | direction reference and semver |

A rule is `match(file: { path, source }): StackRuleMatch[]`, so a rule can be
path-aware: `app/**` is a Next.js boundary, `+page.ts` is a SvelteKit boundary.
The registry id is `stack/<pack>/<rule>`, e.g. `stack/nextjs/public-secret`.

## Detection

Detection runs **per package root**, not per repository. A package root is the
repository root or a directory with one of the accepted manifests:

- `package.json`, `composer.json` (JSON dependency tables);
- `pyproject.toml` (PEP 508 `dependencies` + Poetry table), `Cargo.toml`
  (`[dependencies]`), `Gemfile` (`gem "..."`);
- `go.mod` (`require` lines), `pom.xml` (`<artifactId>`), `*.csproj`
  (`<PackageReference Include="..." />`).

A pack is detected from any of three independent signals, and the evidence names
the signal that fired:

1. a declared dependency (`package.json` declares `next`);
2. a canonical config file relative to the package root (`next.config.ts`);
3. a file convention (`app/page.tsx`, `src/routes/+page.server.ts`,
   `server/api/**`).

Config and convention signals belong to the **most specific** package that
contains the path. A workspace root with `workspaces: ["apps/*"]` therefore does
not claim `apps/web/next.config.ts`, and a monorepo with a Next.js app and a
SvelteKit docs site yields exactly two stacks with different package roots.

The repository root is always considered even when the only manifest is nested:
`mix.exs`, `tauri.conf.json` and root path conventions live there, and a Phoenix
app with an `assets/package.json` (or a Tauri app with only
`src-tauri/Cargo.toml`) must still be detected. A path still belongs to its most
specific manifest root, so the root row never claims a nested app's config file
or convention. When no accepted manifest exists at all, the repository root owns
every path (the generated-source-tree fallback).

A detected framework with no pack is an `UnsupportedStack`: the report renders
it `unchecked` with the framework name. Libraries and runtimes recorded in the
matrix (React, Drizzle, Node, Docker) are not forced into an `unchecked` hole —
the database, API, devops and language domains already audit them.

## Conformance gate

A pack is not trusted because it has the right shape on paper. Registration is
gated twice, exactly like language packs:

1. `StackPackRegistry` refuses a loader whose id has no conformance suite
   (`MissingStackConformanceError`).
2. Loading runs the suite and throws with every issue
   (`StackPackConformanceError`), so a deficient pack never registers.

The shipped suite (`STACK_CONFORMANCE_SUITE`) proves:

| check | what fails |
|---|---|
| `detection` | no dependency/config/convention, or an invalid convention regex |
| `catalog` | implemented pack metadata drifts from `STACK_CATALOG` |
| `rules` | duplicate/invalid id, bad semver/severity/detector, empty metadata, bad fixture does not fire, good fixture fires |
| `corpus` | no clean/defect case, unknown expected rule, clean case produces a finding, defect case misses or adds a finding |
| `prompt` | empty `focus`, `idioms` or `contextRecipe` |
| `priority` | invalid priority |

`bun scripts/audit-conformance.ts` loads every shipped pack through the
registry, registers its rule fixtures in the shared lint and fails on any issue.
A rule without a bad/good fixture is refused there as well.

## Catalogue matrix

`stacks/catalog.ts` records the default matrix. `implemented: true` means a pack
module exists; a declared-but-absent **framework** is detected and reported
`unchecked`; a library/runtime row is recorded for the profiles and the report.

| priority | pack | kind | state |
|---|---|---|---|
| P0 | `sveltekit`, `hono` | framework | **implemented** |
| P0 | `capacitor` | framework | declared, absent |
| P0 | `drizzle`, `solid` | library | **implemented** |
| P0 | `effect`, `mcp-sdk`, `sqlite-libsql`, `opentelemetry`, `tree-sitter` | library | recorded |
| P0 | `bun` | runtime | **implemented** |
| P0 | `node`, `docker`, `traefik`, `ansible` | runtime | recorded |
| P1 | `nextjs`, `nuxt`, `astro`, `remix`, `express`, `fastify`, `nest`, `koa` | framework | **implemented** (`audit-stack-js-ts-frameworks`) |
| P1 | `fastapi`, `gin`, `echo`, `fiber`, `go-net-http`, `axum`, `actix` | framework | **implemented** (`audit-stack-python-go-rust`) |
| P1 | `tauri`, `phoenix` | framework | **implemented** (`audit-stack-tauri-elixir-phoenix`) |
| P1 | `django`, `react-native`, `flutter`, `spring-boot`, `laravel`, `symfony`, `rails`, `dotnet` | framework | declared, absent |
| P1 | `react`, `vue`, `trpc`, `prisma` | library | **implemented** |
| P1 | `sqlalchemy`, `pydantic`, `gorm` | library | **implemented** |
| P1 | `sqlx` | library | recorded |
| P1 | `vite` | runtime | **implemented** |
| P1 | `egui`, `iced`, `slint`, `dioxus`, `leptos`, `gpui`, `relm4`, `winit` | framework | declared, absent (unchecked) |
| P2 | any `.nocowboy/audit/stacks/<id>/stack.json` | developer | **loaded locally** |

Declared-but-absent frameworks therefore appear in a run as
`unchecked: unsupported framework: <name> (no StackPack)` — never as clean.
The family items (`audit-stack-js-ts-frameworks`, `audit-stack-python-go-rust`)
add packs by appending one dynamic loader in `defaultStackPackLoaders()` and one
catalogue row; no detection, scan or report code changes. Python/Go/Rust packs
are documented in `docs/features/audit-stack-python-go-rust.md`, which also adds
the Rust language pack the framework packs depend on for honest coverage.

## P2 local packs

A developer extends the audit without touching core code:

```
.nocowboy/audit/stacks/custom/stack.json
```

The JSON declares `id`, `title`, `language`, `frameworks`, `priority: "P2"`,
`detection`, declarative `rules` (a regex `pattern`, optional `path` filter,
`examples`, `rationale`, `fix`), `semantic` and `corpus`. The core compiles it
into the same `StackPack` type, registers it with the same conformance suite and
detects it from the same catalogue order. No module is imported from the pack
directory and no network is touched: a rule is a regex, not arbitrary code.

A local pack that cannot be read or fails conformance is **not registered**; the
run reports it `unchecked` with the load/conformance error, and
`discoverLocalStackPacks` returns it in `errors`. A local pack may declare a
language the core registry does not know; the run registers its rule descriptors
in the run-local registry so coverage stays honest without a core change.

## Wiring into the run

- **Deterministic rules** — `runAuditWorkflow` calls `runStackAudit` on every
  invocation (cheap, deterministic, outside the source cache). Detection reads
  the full path list; rule execution is scoped to the changed files in a `diff`
  run, so a gate never reports a pre-existing issue. Findings join `selected`
  and the ratchet.
- **RISE domain** — `analyzeRiseFiles` runs the same stack audit and returns
  `stacks`; `renderRiseSection` appends the `## Stack packs` section.
- **Semantic prompt** — detected packs contribute a `## Stack pack focus`
  section (focus, idioms, context recipe) to `renderSemanticPrompt`; the
  workflow passes the recipes of stacks whose package contains the subsystem.
- **Report** — `renderStackSection` prints a table (pack, language, frameworks,
  priority, package root, rules, files, findings, status) and names every
  `unchecked` or `empty` stack with its reason. The release/full report includes
  it when a stack was detected.
- **Unchecked zones** — every non-`checked` coverage row becomes a zone
  (`stack:<id>`) in the confidence report, so an unsupported framework or a
  failed pack is visible.

## Acceptance criteria → evidence

| AC | evidence |
|---|---|
| detected by manifest/config/convention; Next.js, SvelteKit, Nuxt | `test/nocowboy/audit/stacks/stack-packs.test.ts` — "detects Next.js…", "detects SvelteKit…", "detects Nuxt…", "config alone detects a stack" |
| a pack without conformance does not register | "a loader without a conformance suite is refused", "a pack without detection does not register", "a pack without a corpus or prompt does not register" |
| unsupported stack is `unchecked` | "a detected framework with no pack is unsupported…", "an unsupported framework is an unchecked coverage row with its name", workflow test asserts the `stack:astro` zone |
| framework rules and prompts actually apply | "a Next.js defect fixture produces its pack rule", "the SvelteKit clean fixture produces no finding", "the pipeline passes the detected stack recipe to the agent", workflow test |
| monorepo with two stacks | "a monorepo detects one stack per package root" (`apps/web:nextjs`, `apps/docs:sveltekit`) |
| base matrix recorded | "P0, P1 and declared-but-absent entries are recorded", "implemented packs match the loader set and the registry rules" |
| P2 local pack without core changes | "a local pack is detected, loaded and run without a core change"; `custom` is absent from `STACK_CATALOG` |
| report has a stack section | "the report has a stack section with status and framework names" |

Commands:

```
cd packages/opencode && bun run typecheck
cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
bun scripts/audit-conformance.ts
bun scripts/audit-baseline-guard.ts
```

The graph audit's repository check stays at zero new findings: the new modules
are reachable exports, and no finding was baselined away.

## Deliberate limits

- The shipped rules are the exemplar packs, the JS/TS framework set
  (`docs/features/audit-stack-js-ts-frameworks.md`) and the Python/Go/Rust set
  (`docs/features/audit-stack-python-go-rust.md`). The rest of the catalogue is
  declared-but-absent and renders `unchecked`; the remaining family items add
  the rule bodies for other ecosystems.
- Detection reads dependencies and file names, never executes a project's build.
- A pack is deterministic: no network, no model, no subprocess. The semantic
  recipe is text handed to the existing semantic pass, which remains an injected
  agent.
