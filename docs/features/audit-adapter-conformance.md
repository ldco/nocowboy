# Adapter conformance — one catalog, a mandatory suite

**ID:** `audit-adapter-conformance`
**Status:** implemented
**Scope:** `packages/opencode/src/nocowboy/audit/languages`, `packages/opencode/src/nocowboy/audit/capability.ts`, `packages/opencode/src/nocowboy/audit/registry.ts`

Language packs and trust-boundary adapters are the most fragile part of the
audit: an unanchored matcher can fire inside a comment, a pack can be registered
but never loaded by the full run, and a new language can silently become an
unsupported hole. This feature makes the catalog the single source of truth and
makes conformance a registration condition, not a convention.

## One catalog

`languages/catalog.ts` (`PACK_CATALOG`) is now the only place a language is
described. One `PackDescriptor` carries:

| field | meaning |
|---|---|
| `language` | canonical id (`typescript`, `python`, `go`) |
| `detection` | extensions and manifests that prove the language |
| `parser` | declared `parse` / `definitions` / `calls` / `confidence` |
| `adapters` | rule-scanner and trust-boundary adapters, with the extensions they read and their fixture files |
| `rules` | rule id, version, severity, detector, scope, security flag |
| `source`, `version` | provenance and pack revision |

Detection maps are derived from this catalog, not hand-maintained:

- `PACK_EXTENSION_LANGUAGE` — every pack extension → language;
- `DETECTED_MANIFEST_LANGUAGE` — every manifest, covered or not → language;
- `UNSUPPORTED_LANGUAGE_MANIFESTS` — languages the audit recognises but has no
  pack for (`rust`, `java`, `kotlin`, `php`, `ruby`, `swift`);
- `MANIFEST_SUFFIX_LANGUAGES` — suffix manifests such as `*.csproj`.

`languages/detect.ts` reads those maps. A manifest or extension cannot be
claimed twice or dropped without a code change in the catalog.

The parser matrix in `audit/capability.ts` stays the authority for per-extension
capabilities. Conformance fails when a pack's declared `parse`, `definitions`,
`calls` or `confidence` disagrees with the matrix. `.pyi` is now explicitly
unrouted (`parse: false`) instead of being absent from the matrix.

## Conformance suite

`languages/conformance.ts` defines `PACK_CONFORMANCE_SUITE` (id
`language-pack-conformance`, version `1.0.0`). For one pack it proves:

1. **Catalog** — pack language, title, version, source, detection and parser
   metadata equal the catalog entry.
2. **Detection** — every declared extension selects only this language; every
   declared manifest selects only this language; neither probe produces
   unsupported coverage.
3. **Parser** — every extension exists in the capability matrix and the declared
   capabilities equal the union of its entries; calls cannot exist without
   definitions.
4. **Adapters** — each adapter id is unique, reads only declared extensions,
   a rule-scanner covers every detection extension, and every extension has an
   adapter. A trust-boundary adapter's extension set must equal
   `BOUNDARY_EXTENSIONS[language]`.
5. **Rules** — rule ids are unique and well formed, severity/detector are from
   the finding contract, message/source/rationale/fix/scope are non-empty, the
   security notes match the security rules, and catalog metadata matches the
   implementation.
6. **Fixtures** — each rule has a non-empty `bad`/`good` pair; `match(bad)` fires
   at least once with a valid line and evidence; `match(good)` returns nothing.
7. **Registry lint** — the `(language, ruleId)` identity is unique, semver is
   valid, the scope is not blank, the detector is known and a rule id prefixed
   `language/<lang>/` is registered under that same language.

`ConformanceRegistry` maps a language to its suite. `defaultConformanceRegistry()`
registers the shipped suite for every catalog language.

## Registration gates

`LanguagePackRegistry` (the loader the audit actually uses) enforces two gates:

- **Construction:** a loader for a language with no conformance suite throws
  `MissingConformanceSuiteError`. A new pack cannot be wired in without
  declaring its suite.
- **Load:** after the pack module is imported, the suite runs. Any issue throws
  `PackConformanceError` with the full issue list, so a pack with no rules, a
  missing fixture, a matcher that does not fire or an unsupported capability can
  never register. There is no "pass with warnings" path.

Both errors are covered by `conformance.test.ts`, including a pack with zero
rules, a pack whose only rule has empty fixtures, and a loader for an unregistered
language.

## Registry lint

`languages/lint.ts` exports `lintRuleRegistry`, `assertRuleRegistryClean`, the
`RuleLintError` aggregate and `ruleFixtureKey`. It reports:

- `duplicate-rule` for a duplicate `(language, ruleId)` after normalization;
- `invalid-semver`, `empty-scope`, `empty-id`, `empty-language`,
  `invalid-detector`;
- `language-prefix-mismatch` when a rule id names a different language;
- `missing-fixture` for a language-pack rule without a fixture pair;
- `invalid-fixture` for empty or identical bad/good fixtures.

Fixtures are required for language-pack rules (`language/<lang>/<id>`); other
core rules are exercised by their own suites. `assertRuleRegistryClean` throws a
single `RuleLintError` with every issue attached.

## Adapter fixtures and explicit coverage

`languages/conformance-report.ts` (`runShippedConformance`) is the repository
gate. It loads every shipped pack through the real registry, checks every adapter
fixture path on disk, runs the bad fixture through `analyzeBoundaryFile` (it must
produce an unvalidated site) and the good fixture (it must not), and proves
explicit unsupported coverage:

- an unsupported extension (`rust`) is returned as an `unsupported-language`
  coverage entry, not a clean result;
- an unsupported manifest (`Cargo.toml`) is returned as an
  `unsupported-language` coverage entry;
- a boundary framework without an adapter (Java Spring) is returned as an
  `unsupported-framework` coverage entry.

Unsupported is a first-class return value everywhere, never a silent skip.

## CI gate

```bash
bun scripts/audit-conformance.ts
bun run --cwd packages/opencode typecheck
bun run --cwd packages/opencode test audit/languages
```

`.husky/pre-commit` runs `scripts/audit-conformance.ts` as a blocking step right
after the quality ratchet, so every commit executes the gate. The script fails
when any pack or adapter issue exists or when `lintRuleRegistry` reports a
problem for `CORE_RULES`. `conformance.test.ts` and `lint.test.ts` are the
test-level guarantees and run under the audit test filter. Adding a pack or
adapter requires a catalog descriptor, a conformance suite and fixtures;
otherwise the hook exits non-zero and the commit is refused.

## Acceptance criteria mapping

| AC | Evidence |
|---|---|
| Every pack/adapter passes conformance | `runShippedConformance({ root })` returns `passed: true` with 3 packs and 5 adapters; `conformance.test.ts` |
| A pack without fixtures/rules does not register | `LanguagePackRegistry.load` throws `PackConformanceError`; negative tests in `conformance.test.ts` |
| Unsupported coverage is explicit | detection + report probes in `conformance-report.ts`; `detect.test.ts` and `conformance.test.ts` |
| Registry lint catches duplicates/semver/fixtures | `lint.ts`; negative cases in `lint.test.ts` |
| CI gate rejects a pack without a suite | `MissingConformanceSuiteError` at registry construction; `scripts/audit-conformance.ts`; test in `conformance.test.ts` |

## Residual risks

- Conformance executes matchers on the inline bad/good fixtures, not on every
  project file; a matcher can still be over-broad on real source. The pack rules
  remain heuristic by design and are labelled `confidence: confirmed` only for
  a proven match.
- Parser capabilities are declared per pack and cross-checked against the
  per-extension matrix; the matrix itself still comes from the indexing package,
  so an indexing change is caught by conformance but not by static typing.
- Adapter business behaviour beyond the bad/good pair is covered by the existing
  boundary suite; conformance only proves routing, fixture polarity and explicit
  unsupported-framework coverage.
