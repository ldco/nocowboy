# Tauri / Phoenix StackPacks

Tauri and Phoenix were detected by the catalogue but reported `unchecked`,
because no pack covered their actual boundaries. This item ships both packs:
`packs/tauri.ts` owns the Tauri **webview security** surface (capabilities, CSP,
IPC), and `packs/phoenix.ts` owns the Phoenix/Ecto surface (LiveView auth,
N+1, migrations). Rust-native GUI rules are explicitly **not** here — they
belong to `audit-stack-rust-gui` and `packs/rust-gui.ts`.

Every pack is data plus runnable matchers: one module under
`audit/stacks/packs/`, one line in `defaultStackPackLoaders()`, one catalogue
row flipped from `implemented: false` to `implemented: true`. The shared
conformance suite refuses a pack whose catalogue metadata, detection, fixtures,
corpus or prompt do not match.

## What shipped

| pack | language | kind | detection signal | rules |
|---|---|---|---|---|
| `tauri` | rust | framework | `Cargo.toml`/`package.json` declares `tauri`/`@tauri-apps/api`, `tauri.conf.json`, `src-tauri/` convention | 3 |
| `phoenix` | elixir | framework | `mix.exs`, `lib/*_web/` convention, `config/runtime.exs` convention | 3 |

## Rules

### Tauri (`tauri`) — web-shell security only

| rule | severity | fires on |
|---|---|---|
| `capabilities-all` | error | `"all": true` inside a v1 `allowlist` object, or a `*`/`<plugin>:*` wildcard inside a `permissions` array (v1 `tauri.conf.json`, v2 `capabilities/*.json` or an inline capability) |
| `csp-disabled` | warning | `"csp": null` or `"csp": ""` in `tauri.conf.json` (explicit disable; absence is not claimed because platform configs merge over the base file) |
| `ipc-unvalidated` | warning | a `#[tauri::command]` handler whose parameters include a raw `String`/number/`char`/`bool`/`Vec<u8>`/`Option<raw>` and whose body has no validation, guard or parse signal |

The v1 allowlist is read **inside** its `"allowlist"` object, so a bare `"all":
true` key elsewhere in a config or capability file is not a grant (a regression
test pins this). A capability file is judged by its `permissions` array only.

The pack intentionally declares **only** these three rules. Rust-side defects —
`unsafe`/FFI, blocking the UI thread, bundling/notarization, panic/unwrap, frame
timing — are the Rust GUI item's rules. The dedicated test asserts the Tauri
rule set and rejects any rule id that would duplicate them. Updater signatures,
sidecar permissions, remote navigation and secrets are in the semantic recipe
(`focus`, `idioms`, `contextRecipe`) because they need the resolved capability
graph, not a text pattern.

### Phoenix (`phoenix`) — LiveView, Ecto, migrations

| rule | severity | fires on |
|---|---|---|
| `liveview-no-auth` | error | a LiveView under a privileged scope (`admin`, `dashboard`, `settings`, `account`, `billing`, `moderation`) with a `mount/3` and no `current_user`/`current_scope`/`on_mount`/auth hook |
| `ecto-n-plus-one` | warning | a `Repo.all/one/get/get_by/preload/aggregate` call inside the per-element argument of `Enum.map/each/filter/flat_map/reduce`, or inside a `for` comprehension body (`do ... end` block or `do:` keyword, including a head wrapped onto the next line) |
| `migration-no-rollback` | warning | `use Ecto.Migration` with `up/0` but no `down/0`, or `change/0` containing a one-argument `execute/1` |

`liveview-no-auth` is scoped to privileged paths on purpose: a public LiveView
legitimately mounts without auth, so a blanket "any LiveView without auth" rule
would be a false-positive machine. The semantic recipe still asks for
authorization across every privileged scope, channels included.

## Detection

Detection is per package root, from a declared dependency, a config file or a
path convention. The evidence column names what proved the stack.

- **Tauri** — `Cargo.toml` `[dependencies] tauri = ...` (parsed by the existing
  manifest reader), `package.json` `@tauri-apps/api`, the canonical
  `tauri.conf.json`/`tauri.conf.json5` (platform variants included) and the
  `src-tauri/` convention. A Tauri repo has two package roots (the web root and
  `src-tauri`); each root is reported separately, which is the detector's
  documented per-package behaviour.
- **Phoenix** — `mix.exs` is the canonical config signal, plus the
  `lib/*_web/` and `config/runtime.exs` conventions. `mix.exs` is not one of the
  manifests `manifest.ts` parses, so the pack does **not** invent a dependency
  from a file it did not read; detection is evidence-based (config/convention).

### The repository root is always a package root

A config signal at the repository root must not be lost because the only
accepted manifest is nested. A Phoenix app with an `assets/package.json` (or a
Tauri app whose only manifest is `src-tauri/Cargo.toml`) is still detected at
the root from `mix.exs`/`tauri.conf.json`/the convention. A path still belongs
to its most specific manifest root, so the root row never claims a nested app's
file; with no manifest at all, the root owns every path. Regression test:
"Phoenix is detected at the repository root when a nested manifest exists".

### Elixir has a framework pack, not a language pack

`.ex`/`.exs` already map to the `elixir` capability label, but no Elixir
**language** pack ships yet. The language domain therefore still reports Elixir
files as `unsupported-language` (unchecked), while this pack adds the framework
rules. That is deliberate and visible: the pack never claims language-level
coverage it does not have.

### Framework configuration is rule input

Tauri capabilities and CSP are JSON, so `scanStack`'s readable-source set now
includes `json`/`json5` (alongside code and `ex`/`exs`). Manifests stay excluded
(`isStackManifestPath`), and every pack's rules are path-scoped (`whenPath`), so
existing packs do not gain findings from JSON files they never claim. The
root-based test reads a project tree through the real reader, so the JSON
surface is proven end to end, not only from an in-memory file list.

## Matcher discipline

A stack rule must never depend on shared mutable state or mis-split arguments:

- every rule creates or clones its regular expressions per call. The v1
  allowlist gate used to carry `lastIndex` between files, which silently
  disabled the rule on a later, shorter config; it now reads a fresh pattern and
  the regression test runs the matcher on two files in sequence.
- `splitTopLevel` skips `->`/`=>` arrows and never drives its nesting depth
  negative, so a Rust closure type (`Box<dyn Fn() -> bool>`) or an Elixir
  `fn x -> ... end` argument still splits at the top-level commas.
- a comprehension body is resolved from the `do ... end` block or the `do:`
  keyword, and the head may wrap: `for post <- posts,` followed by
  `do: Repo.preload(...)` on the next line is still one comprehension.

## Corpus and conformance

Each pack ships at least one clean case (zero findings) and one defect case per
rule with the exact expected `(rule, path)` set:

- `tauri`: clean project (CSP set, narrow capability, typed command) and a v1
  `allowlist: { all: false }` project; defect cases for v1 `allowlist.all`, a v2
  wildcard permission, a plugin wildcard (`dialog:*`), explicit CSP off and a
  raw IPC command.
- `phoenix`: clean project (public LiveView, auth-checked admin LiveView,
  `Repo.preload` over the collection, reversible migration); defect cases for
  an unauthenticated privileged LiveView, per-element `Repo.preload` (block and
  `do:` keyword forms) and an irreversible `execute/1`.

The shared `STACK_CONFORMANCE_SUITE` runs the corpus through the same
`scanStack` the repository run uses, so a clean case that produces a finding or
a defect case that misses/extra-fires fails registration.

## Report

`renderStackSection` prints the detection `evidence` column and the per-rule
`### Framework rule evidence` list. A `checked` Tauri/Phoenix row names
`src-tauri/Cargo.toml declares tauri` / `config file mix.exs`, and each fired
rule carries the matched source line. A detected framework that is still
unpacked (for example a Rust GUI toolkit) stays `unchecked` with its framework
name, never `clean`.

## Acceptance criteria → evidence

| AC | evidence |
|---|---|
| Tauri and Phoenix are detected; bad/good cases exist | `test/nocowboy/audit/stacks/tauri-elixir-phoenix.test.ts` — "Tauri is detected from the Cargo dependency and its config file", "Phoenix is detected from mix.exs and the lib/*_web convention", "Phoenix is detected at the repository root when a nested manifest exists", "a project tree on disk is detected and scanned through the reader"; `stack-packs.test.ts` — "every shipped pack passes its own bad/good fixtures and corpus" |
| Tauri capabilities "all", CSP off, IPC without validation | same file — "Tauri capabilities 'all', CSP off and unvalidated IPC are flagged" |
| Phoenix LiveView without auth, Ecto N+1, migration without rollback | same file — "Phoenix LiveView without auth, Ecto N+1 and irreversible migration are flagged" |
| Clean cases without FP; unsupported stack is `unchecked` | "clean Tauri and Phoenix projects produce no finding", "a Rust GUI framework without a pack stays unchecked, not clean" |
| Matcher precision (no cross-file state, closure-safe, `do:` comprehension) | "the v1 allowlist rule does not carry regex state between files", "a capability file is judged by its permissions, not by an `all` key", "splitTopLevel keeps a closure arrow from breaking the argument split", "a one-line `for ..., do:` comprehension with a per-element query is flagged", "a wrapped `for ..., do:` comprehension is flagged and a query-free one is not" |
| Report has a stack section with evidence | "the stack report carries detection evidence and rule evidence" |

## Commands

```
cd packages/opencode && bun test test/nocowboy/audit/stacks/tauri-elixir-phoenix.test.ts
cd packages/opencode && bun test test/nocowboy/audit/stacks/stack-packs.test.ts
cd packages/opencode && bun run typecheck
bun scripts/audit-conformance.ts
bun scripts/quality-ratchet.ts
```

## Self-audit

Neither pack fires on this repository: there is no `tauri.conf.json`,
`src-tauri/` tree or `mix.exs`, and `packaging/nocowboy-daemon/src/main.rs`
declares no Tauri command. Running the same `runStackAudit` the workflow uses
over this tree detects neither stack and returns 0 findings, so the new rules
are proven FP=0 here rather than baselined away. `bun scripts/audit-conformance.ts`
passes with 30 stack packs and 468 registered rules, and
`bun scripts/quality-ratchet.ts` stays at its committed baseline (no new
non-null assertion was introduced).

## Deliberate limits

- **Heuristic signals.** `ipc-unvalidated` treats any `if`/`match`/`parse`/
  `is_empty` in the command body as validation; `liveview-no-auth` treats a
  mention of an auth identifier anywhere in the module as proof. Both are
  text-level rules, not dataflow: the semantic pass (and this pack's recipe) is
  where those cases are read properly.
- **Privileged paths only.** A LiveView is privileged by path segment; a
  privileged module filed outside `admin`/`dashboard`/... is not flagged.
- **Direct query forms.** `ecto-n-plus-one` covers `Enum.*`, `for` and
  `Repo.*`; streaming (`Stream.*`, `Task.async_stream`) is not modelled.
- **CSP absence.** Only an explicit `null`/empty CSP is a finding; Tauri merges
  platform configs, so an absent base value cannot be proven disabled.
- **Tauri v1 and v2.** Both capability shapes are read; updater signing,
  sidecars, remote navigation and secret handling stay semantic.
- **Elixir language coverage.** As above, Elixir files still appear as
  `unsupported-language` until a language pack exists; the stack pack is not a
  substitute for it.
- **Known repository-wide drift (unrelated).** `bun run test test/nocowboy/audit/`
  currently has one pre-existing failure in `graph/dead-exports`
  (`packages/opencode/src/nocowboy/mcp/lifecycle.ts`, export `Replacement`).
  It reproduces on a pristine `HEAD` extraction with none of this item's files
  and is not caused by these packs; it is a stale graph baseline record, fixed
  separately.
