# Dependency audit — supply chain, not only CVEs

> Roadmap item `audit-deps-vulns` (v1.26.0). New audit domain:
> `packages/opencode/src/nocowboy/audit/deps/`.

## What was built

The dependency audit reuses the existing audit machinery end to end:

- `AuditFinding` from `audit/finding.ts` — stable id, severity, confidence,
  evidence and repro for every dependency finding.
- `AuditRuleRegistry` / `CORE_RULES` from `audit/registry.ts` — the 11 dependency
  rules are registered under the language-independent `dependency` language.
- `AuditBaseline` / `compareFindings` from `audit/baseline.ts` — baseline support
  with `scripts/audit-deps-baseline.json`, stable-id comparison, no second schema.
- `renderDepsSection` is rendered by the existing release/full report renderer
  (`audit/release-report.ts`) when a dependency result is supplied, so the
  report has one document shape.

### Module map

| File | Responsibility |
| --- | --- |
| `deps/types.ts` | Dependency model, peer requirements, unchecked-input contract |
| `deps/parsers/*` | npm/bun, pip/uv, go.mod, Cargo.lock, composer.lock, Gemfile.lock, NuGet, Maven, Gradle, Dockerfile, workflow parsers |
| `deps/advisories.ts` | Versioned offline advisory snapshot + semver matching; trust-boundary parser |
| `deps/online.ts` | Optional OSV lookup; injected `fetch`, off unless `online.enabled === true` |
| `deps/licenses.ts` | Forbidden/incompatible license policy (SPDX expressions) |
| `deps/outdated.ts` | Versioned latest-version snapshot, major/minor/patch levels |
| `deps/unused.ts` | Import extraction and conservative unused-direct-dependency detection |
| `deps/duplicates.ts` | Same package resolved to several versions |
| `deps/peers.ts` | Peer ranges vs resolved versions |
| `deps/supply-chain.ts` | Lockfile integrity, mutable sources, typosquatting, unpinned images/actions |
| `deps/sbom.ts` | Deterministic CycloneDX 1.5 JSON SBOM |
| `deps/baseline.ts` | Dependency baseline over the shared baseline format |
| `deps/report.ts` | Deps report section with severity / CVE / package / evidence |
| `deps/scan.ts` | Discovery, orchestration, dedupe, SBOM write; `hasParsingHoles` |
| `deps/registry.ts` | Catalog rules for `nocowboy audit rules` |

### CLI

```sh
# Offline audit (default; no network)
bun run --conditions=browser src/index.ts audit deps

# JSON report and CycloneDX artifact
bun run --conditions=browser src/index.ts audit deps --json --sbom deps.sbom.json

# Baseline: compare against accepted debt
bun run --conditions=browser src/index.ts audit deps --baseline scripts/audit-deps-baseline.json

# Explicit online OSV lookup (opt-in; never used by tests)
bun run --conditions=browser src/index.ts audit deps --online
```

Exit codes: `0` clean, `1` new finding above the configured baseline,
`2` a parsing hole (unsupported/unparsable input) or a failed online lookup
that left the audit incomplete. A missing baseline file is an empty baseline.

### Supported inputs

Parsed: `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `bun.lock`,
text-form `bun.lockb`, `requirements*.txt`, `uv.lock`, `go.mod`, `Cargo.lock`,
`composer.lock`, `Gemfile.lock`, `packages.lock.json`, `*.csproj`, `pom.xml`,
`gradle.lockfile`, `Dockerfile*`, `.github/workflows/*.yml|yaml`.

Recognized-but-unsupported lockfiles are discovered and recorded as
`unsupported-format` so a Yarn/Pnpm/Poetry repository cannot look clean:
`yarn.lock`, `pnpm-lock.yaml`, `shrinkwrap.yaml`, `Pipfile.lock`, `poetry.lock`,
`pdm.lock`, `conan.lock`, `mix.lock`, `Package.resolved`, `Podfile.lock`,
`pubspec.lock`, `packages.config`, `deno.lock`, `flake.lock`. A repo that uses
one of these gets exit code `2` from `audit deps` until a parser is added.

Unchecked, never fatal:

- binary `bun.lockb` (export `bun.lock` text to audit it);
- malformed lockfile/manifest JSON/TOML/XML (parser message retained);
- unknown formats passed directly to `parseDependencyFile`;
- Maven `${property}` and NuGet/POM versions that cannot be resolved from the
  file (`unresolved-version`);
- unpinned Python requirements (`unpinned-requirement`);
- manifest version ranges that are not resolved versions
  (`unresolved-manifest-range`);
- an online lookup failure (`online-lookup-failed`), with the offline snapshot
  still applied.

## Acceptance criteria → evidence

### AC1 — known vulnerable version found offline; clean lockfile has no findings

`test/nocowboy/audit/deps/offline-clean.test.ts`

- vulnerable fixture `fixtures/vulnerable/package-lock.json` (lodash 4.17.20)
  produces `deps/cve` with `CVE-2021-23337`, severity `error`, evidence
  `cve: CVE-2021-23337` and `package: npm/lodash@4.17.20`;
- clean fixture `fixtures/clean/package-lock.json` produces
  `report.findings === []`, `report.unchecked === []` and 3 SBOM components.

### AC2 — offline works with no network; online is optional

`offline-clean.test.ts`

- a default run and `online: { enabled: false, fetch }` make **zero** fetch calls;
- `online: { enabled: true, fetch }` with an injected stub consumes exactly one
  call and applies the returned advisory;
- a rejected online lookup falls back to the bundled snapshot and records
  `online-lookup-failed` as unchecked;
- the reviewed JSON snapshot
  `fixtures/advisories/offline-snapshot.json` equals the bundled runtime
  snapshot, and the snapshot parser rejects a malformed payload.

### AC3 — licenses, SBOM, typosquatting, pinned actions/images

`test/nocowboy/audit/deps/checks.test.ts`

- `GPL-3.0-only` in `composer.lock` → `deps/license` severity `error`;
- CycloneDX 1.5 SBOM is byte-identical across two runs, has `urn:uuid:` serial,
  Composer purls and the declared license;
- `expres` (edit distance 1 from `express`) → `deps/typosquat`;
- duplicate lodash 4.17.20/4.17.21 → `deps/duplicate`;
- `node:latest` base image → `deps/unpinned-image`; digest/SHA pins are clean;
- `actions/checkout@v4` and `docker://alpine:3` → `deps/unpinned-action`;
- integrity mismatch (two different hashes for the same identity) is
  `critical`; a registry entry without `integrity` is `warning`; a mutable
  `git+https://…` source is `deps/unverified-source`;
- peer range `>=17` with react 16.14.0 → `deps/peer-conflict`;
- direct runtime `left-pad` with no import → `deps/unused`;
- outdated lodash → `deps/outdated`.

`test/nocowboy/audit/deps/parsers.test.ts` covers every ecosystem parser,
malformed JSON, unknown format and the Dockerfile/workflow readers.

### AC4 — report deps section with CVE/severity/evidence; offline + clean tests

`test/nocowboy/audit/deps/report-baseline.test.ts`

- `renderDepsSection` contains `## Dependency audit (supply chain)`,
  `| severity | rule | CVE | package | evidence |`, `CVE-2021-23337` and
  `package: npm/lodash@4.17.20`;
- the baseline accepts known findings (`ok`, zero new) and reports new ones
  against an empty baseline;
- an SBOM path writes a CycloneDX file; unchecked inputs render in the report.

## Verification

```sh
cd packages/opencode
bun run typecheck
bun run script/test-runner.ts nocowboy/audit
```

Both commands pass in this branch. The full audit suite is 51 files, including
the 4 new dependency-audit test files, `registry.test.ts`, `language-packs.test.ts`,
`report.test.ts` and `release-report.test.ts`.

## Design notes

- **Deterministic.** No clock in the offline path; SBOM serial is derived from
  the component set; snapshots are fixed, versioned data.
- **No new dependency.** JSON/JSONC, TOML tables, XML tags, Dockerfile and
  workflow `uses:` lines are parsed directly; semver is already a dependency.
- **No `any`.** External payloads (advisory JSON, online OSV response) go through
  trust-boundary validators and throw named errors.
- **Conservative heuristics.** Typosquatting requires the same first character
  (and the same last character at distance 2); unused detection skips ecosystems
  whose import names are namespaces rather than package coordinates
  (Composer/NuGet/Maven/Gradle) and packages whose import name is unknown.
- **One finding contract.** CVE/package identity travel in evidence lines, so the
  report renders them without extending `AuditFinding`.
