# Language packs — concrete audit rules per language

The audit is language-independent by contract: the harness is written in
TypeScript, but a user's repository can be anything. A **language pack** is the
audit's knowledge about one language — how to detect it, what the parser can
prove about it, and a set of runnable detectors. Three packs ship today:
TypeScript/JavaScript, Python and Go.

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
```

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
  plus the manifests of languages without a pack (`Cargo.toml`, `pom.xml`,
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

Each pack is budgeted at **2–4k tokens** of declarative content (rules,
rationale, fix, examples, idioms, conventions, security notes), measured by
`estimatePackTokens`. The test asserts the range for every shipped pack.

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

Only TS/JS have structured definitions and call edges. Python and Go report
`parse: true, definitions: false, calls: false, confidence: none`; their rules
are text/structure detectors, and graph rules do not claim call edges for them.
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
