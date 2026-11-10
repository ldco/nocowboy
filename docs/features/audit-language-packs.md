# Language packs — concrete audit rules per language

The audit is language-independent by contract: the harness is written in
TypeScript, but a user's repository can be anything. A **language pack** is the
audit's knowledge about one language — how to detect it, what the parser can
prove about it, and a set of runnable detectors. Five packs ship today:
TypeScript/JavaScript, Python, Go, Rust and Shell (bash/sh/zsh).

```
packages/opencode/src/nocowboy/audit/languages/
  types.ts          language pack contract + token estimator
  matcher.ts        shared matcher primitives (offset→line, bracket scan)
  catalog.ts        lightweight rule metadata for CORE_RULES
  detect.ts         detection by extension and manifest
  registry.ts       on-demand loader + scanSource
  typescript/       pack.ts + rules.ts
  python/           pack.ts + rules.ts
  go/               pack.ts + rules.ts
  rust/             pack.ts + rules.ts
  shell/            pack.ts + rules.ts
```

The Shell pack is documented in `docs/features/audit-shell-pack.md`; it exists
so a release script (`.sh`) is examined by the merge gate instead of being
reported "no audit rule covers this language".

## Pack schema

A `LanguagePack` carries:

| field | meaning |
|---|---|
| `language` | canonical id (`typescript`, `python`, `go`) |
| `detection` | extensions and manifests that prove the language |
| `parser` | `parse`, `definitions`, `calls`, `confidence` |
| `rules` | runnable detectors with severity, scope, rationale, fix, bad/good examples |
| `security` | the security subset of `rules`, each with `threat` and `control` |
| `idioms` | typical defects, as classification labels |
| `testConventions` | how this language is tested in a project |
| `source` | where the direction came from (books, spec, linter) |

A rule is a matcher, not prose: `match(source: string): RuleMatch[]`. The pack
test runs every rule on its `examples.bad` (must fire) and `examples.good` (must
not fire). A test that only reads metadata cannot pass this check.

## Detection

`detect.ts` combines two independent signals:

- **Extensions** — the audit capability matrix (`capability.ts`) maps the
  extension to a language. The JS family (`js`, `jsx`, `mjs`, `cjs`) folds into
  the TypeScript pack because it shares the same tree-sitter structure.
- **Manifests** — `package.json`/`tsconfig.json`, `pyproject.toml`/
  `requirements.txt`/`setup.py`/`Pipfile`, `go.mod`/`go.sum`/`go.work`,
  `.shellcheckrc` for shell, plus the manifests of languages without a pack (`Cargo.toml`, `pom.xml`,
  `build.gradle`, `composer.json`, `Gemfile`, `*.csproj`).

A multilingual repository selects every matching pack. A language detected
without a pack is an explicit `unsupported-language` coverage entry naming the
file or manifest that proved it — never a silent "clean". Non-code files
(markdown, CSS, JSON, YAML, SQL) are not languages and are not reported.

`detectProjectLanguages(root)` walks a real project. The walk reuses
`listAuditSourceFiles`, so `.nocowboy/` worktrees, `node_modules`, fixtures and
build output are excluded — a worktree checkout cannot recursively multiply the
scan.

## On-demand loading

`LanguagePackRegistry` holds loaders keyed by language. `load(language)` imports
the pack module on first request and memoizes it; `loadCount(language)` counts
actual imports, not cache hits. `loadProject(input)` detects first and then loads
only the detected languages. A TypeScript-only repository therefore costs zero
Python and zero Go imports.

Each pack is budgeted at **1–4k tokens** of declarative content (rules,
rationale, fix, examples, idioms, conventions, security notes), measured by
`estimatePackTokens`. The floor refuses a stub; the ceiling keeps the prompt
lean. The test asserts the range for every shipped pack.

## Rules

### TypeScript / JavaScript (`typescript`)

| rule | finding |
|---|---|
| `ts-suppress-type-checking` | `@ts-ignore` / `@ts-nocheck` hides the reported incompatibility |
| `ts-dynamic-eval` | `eval` / `new Function` executes string input |
| `ts-unsafe-html-sink` | `innerHTML` / `dangerouslySetInnerHTML` with unsanitized markup |
| `ts-throw-literal` | `throw "..."` loses stack and error type |
| `ts-hardcoded-secret` | credential literal committed to the repository |
| `ts-async-foreach` | async callback in `forEach` is not awaited |

The quality ratchet already owns `as any`, empty catch, floating promises and
non-null assertions; the pack does not duplicate them.

### Python (`python`)

| rule | finding |
|---|---|
| `py-mutable-default-argument` | list/dict/set default shared across calls |
| `py-bare-except` | `except:` swallows control-flow exceptions |
| `py-dynamic-eval` | `eval` / `exec` on string input |
| `py-pickle-load` | unpickling untrusted data |
| `py-subprocess-shell-true` | shell injection through `shell=True` |
| `py-unsafe-yaml-load` | `yaml.load` without a safe loader |

`mutable-default-argument` scans the full, possibly multi-line signature with a
quote-aware bracket scan rather than a single-line regex.

### Go (`go`)

| rule | finding |
|---|---|
| `go-ignored-error` | error discarded with `_ = call()` |
| `go-panic` | panic where an error return belongs |
| `go-default-http-client` | `http.Get`/`http.Post` with no timeout |
| `go-defer-in-loop` | defer stacks resources until the function returns |
| `go-context-todo` | `context.TODO` placeholder in production code |
| `go-goroutine-without-context` | goroutine literal with no cancellation path |

### Rust (`rust`)

| rule | finding |
|---|---|
| `rust-todo` | `todo!`/`unimplemented!` in shipped code |
| `rust-mem-forget` | `mem::forget` leaks the value deliberately |
| `rust-unsafe-without-safety-comment` | `unsafe` block with no `SAFETY:` justification |
| `rust-let-underscore` | `let _ =` discards a `Result` |
| `rust-silent-error-arm` | error swallowed by a catch-all arm |
| `rust-std-mutex-in-async` | `std::sync::Mutex` held across `.await` |
| `rust-boxed-error` | `Box<dyn Error>` erases the error type at a boundary |
| `rust-unbounded-channel` | unbounded channel with no backpressure |

### Shell (`shell`)

| rule | finding |
|---|---|
| `sh-rm-rf-unquoted-variable` | `rm -rf $VAR` with an unquoted expansion |
| `sh-curl-pipe-shell` | `curl … | bash` download-and-execute |
| `sh-chmod-777` | world-writable target |
| `sh-eval-downloaded` | `eval "$(curl …)"` executes a downloaded string |
| `sh-publish-without-errexit` | a publish/deploy script with no fail-fast |

Every shell matcher masks quoted strings and comments before deciding, so an
echoed example or a commented-out command is not a finding. The clean twin is
`sh-pack-clean` in the precision corpus.

`defer-in-loop` tracks brace depth per line (quote- and comment-aware);
`goroutine-without-context` scans the function literal body for `ctx`,
`context.` or `.Done()`.

## Findings and registration

`scanSource(pack, path, source)` runs every matcher and emits contract-valid
`AuditFinding`s with `language`, `ruleId = language/<lang>/<id>`, the rule
version, severity, `confidence: confirmed`, evidence and a repro hint. Repeated
occurrences of one rule in one file dedupe by the stable id contract.

Pack rules are appended to `CORE_RULES` (append-only) through
`LANGUAGE_PACK_RULES` in `catalog.ts`. The catalog carries only metadata, so
listing rules does not load a pack; the pack test asserts the catalog matches the
loaded packs, which prevents drift between the two registries.

## Parser capabilities are honest

Only TS/JS have structured definitions and call edges. Python, Go, Rust and
Shell report `parse: true, definitions: false, calls: false, confidence: none`;
their rules are text/structure detectors, and graph rules do not claim call
edges for them.
The capability matrix in `audit/capability.ts` remains the single source for
that boundary.

## Conformance

Pack registration is gated: a loader whose language has no conformance suite is
refused at construction, and a loaded pack runs `PACK_CONFORMANCE_SUITE` before
it is returned. The suite proves detection, parser honesty, adapter ownership,
bad/good fixtures and explicit unsupported coverage. See
[`audit-adapter-conformance.md`](./audit-adapter-conformance.md) and run
`bun scripts/audit-conformance.ts`.

## Verification

```
bun run --cwd packages/opencode test nocowboy/audit/languages
bun run typecheck
bun scripts/audit-conformance.ts
bun scripts/quality-ratchet.ts
bun scripts/graph-audit.ts
```

`language-packs.test.ts` proves pack presence, detection/catalog sync, the 2–4k
budget, runnable matchers against bad/good fixtures, contract-valid findings,
on-demand load counters, unsupported-language coverage and append-only
`CORE_RULES` registration. `detect.test.ts` proves extension detection, manifest
detection, multilingual selection, non-code exclusion, the explicit unsupported
entry and `.nocowboy` exclusion during a project walk.

## Re-verification after audit #2

Re-checked on 2026-11-09. Audit #2 had reopened this feature on a
verify-directive failure that turned out to be a harness bug, not a regression
here.

The failure was the *cwd*, not the code. Audit #2 executed the feature's
`{ type: "test", path: "packages/opencode/test/nocowboy/audit/languages/detect.test.ts" }`
directive as `bun test '<repo-root-relative path>'` with cwd = the repository
root. The root `bunfig.toml` sets `[test] root = "./do-not-run-tests-from-root"`,
so bun exits 1 before scanning any file:

```
Failed to scan non-existent root directory for tests: ".../do-not-run-tests-from-root"
```

`compileVerify` (`packages/opencode/src/nocowboy/roadmap/verify.ts`, fixed in
`e50fc996fb`) now derives the owning workspace package from the path layout and
compiles the directive into the package-root form; this feature's directives
already carry that form (`cd packages/opencode && bun test <path>`). The
compiler behaviour is pinned by `test/nocowboy/roadmap/verify.test.ts`.

Evidence on this tree, every command run from the repository root exactly as
the directive reads:

| command (cwd = repo root) | result |
|---|---|
| `cd packages/opencode && bun test test/nocowboy/audit/languages/detect.test.ts` | exit 0 — 10 pass, 0 fail, 28 `expect()` calls |
| `cd packages/opencode && bun test test/nocowboy/audit/languages/language-packs.test.ts` | exit 0 — 12 pass, 0 fail, 669 `expect()` calls |
| `cd packages/opencode && bun run typecheck` | exit 0 (`tsgo --noEmit`) |
| `bun run test test/nocowboy/audit/languages` (isolated runner) | exit 0 — 5 files, 5 passed, 0 failed, 0 flaky |

The `test -f` directives resolve: `languages/registry.ts`, `languages/detect.ts`,
`languages/typescript/pack.ts`, `languages/python/pack.ts`, `languages/go/pack.ts`
and this document all exist.

A fresh worktree checkout needs two gitignored bootstrap steps before the gates
mean anything: `bun install --frozen-lockfile` (no `node_modules` in a new
worktree) and `cd packages/nutausik && bun run build` (no `packages/nutausik/dist`;
without it `tsgo` fails `src/index.ts` with TS2307 on `@nocowboy/nutausik/mcp`).
Neither touches tracked code.

Acceptance criteria, and the assertion that proves each one:

| AC | assertion |
|---|---|
| ≥3 packs (TS, Python, Go), detection, ≥5 concrete rules | `language-packs.test.ts:73-78` — `packs.map(language)` is exactly `["go", "python", "rust", "typescript"]`, `rules.length >= 5`, extensions and manifests non-empty; measured: go 6 rules / 2061 tokens, python 6 / 2002, typescript 6 / 2223 |
| every rule has a bad/good fixture (critical) | `language-packs.test.ts:134-145` — `findingsFor(pack, rule.id, rule.examples.bad)` ≥ 1 and `findingsFor(..., examples.good)` equals `[]` for every rule of every pack |
| detection by manifest and by extension | `detect.test.ts:32-37` (`.ts`/`.tsx`), `:55-63` (`pyproject.toml`, `nested/go.mod`, `*.csproj`), `:88-93` (one language keeps both signals once) |
| multilingual repository selects every pack | `detect.test.ts:77-86` — extension + manifest signals yield `["go", "python", "typescript"]`, each entry carrying its own manifests/extensions |
| unknown language is explicit `unsupported-language` coverage, not "clean" | `detect.test.ts:65-73` (manifest), `:97-105` (extension; line 104 asserts coverage is non-empty), `:126-137` (real project walk); `language-packs.test.ts:200-210` proves no pack is loaded for it |
| absent language is never loaded; 2–4k budget with a load counter | `language-packs.test.ts:179-190` — TS-only input yields `{ typescript: 1, python: 0, go: 0 }`, `loadCount("python") === 0`; `:192-198` — second request reuses the memoized pack (`counts.python === 1`); `:87-95` — `estimatePackTokens` within 2000–4000 for every pack |
| every rule is a runnable matcher, proven on a fixture | `language-packs.test.ts:141` — `typeof rule.match` is `function`; `:137-139` runs it. `conformance.ts:310-314` refuses a pack whose matcher does not fire on its bad fixture, `:323-327` refuses one that fires on its good fixture |
| no book prose copied; pack references a source and carries only rules/examples | `language-packs.test.ts:82` and `:142` — pack and rule `source` non-empty; `:87-95` caps the whole declarative payload at 4000 tokens (`types.ts:126-152` measures rules, examples, rationale, fix, idioms, conventions). The `LanguagePack` contract (`types.ts:99-114`) has no free-text body field: the only payload is `rules[].match`. The shipped references are lists, e.g. `typescript/pack.ts:86`, `python/pack.ts:91`, `go/pack.ts:79` |

No source change was needed: every criterion is already enforced by code and by
the suites above. The failure audit #2 reported is fully explained by the
verify-directive cwd bug that the trunk fix removed.
