# ADR: independent harness — declared provenance + ownership policy (v1.9.0)

> Roadmap id: `adr-independent-harness`. ADR:
> [`docs/adr/008-independent-harness.md`](../adr/008-independent-harness.md).

**Outcome:** the "no longer a clone" decision is recorded as two separate,
checkable claims. **Provenance** is declared, not byte-verified, and comes from
`engine-manifest.json`. **Ownership** is an explicit policy — own / shared
platform / adapted / generated — that is already encoded by
`DEFAULT_OWNERSHIP_MANIFEST` and checked by the ownership gate. No product code
changed.

## 1. Provenance — declared, not byte-verified

Source of truth: `engine-manifest.json`, derived by
`scripts/engine-manifest.ts` from git, `package.json` and
`backport-ledger.json`. The fields the ADR relies on:

| Field | Value |
| --- | --- |
| `engine.rootCommit` | `ca721a26f9942817652ee4cbc42bf76da7f5d638` |
| `engine.rootCommitDate` | `2026-06-19` |
| `upstream.project` / `url` | `Kilo Code` / `https://github.com/kilo-org/kilocode.git` |
| `upstream.declaredVersion` | `v7.3.46` |
| `upstream.declaredTagSha` | `f388b60ab579adef7cf1a6c022082100338d6450` |
| `upstream.byteMatchEstablished` | `false` |
| `provenance.kind` | `imported-snapshot` |
| `provenance.confidence` | `declared` |

`provenance.notes` states the reason: the fork was imported as a snapshot; a
byte-for-byte match with the declared tag/SHA was never established; no
`.opencode-version` marker exists.

Independently reproducible checks:

```
$ git rev-parse v7.3.46
f388b60ab579adef7cf1a6c022082100338d6450

$ git rev-list --left-right --count v7.3.46...ca721a26f
22185	1

$ ls -a | grep -i opencode-version
# no match, exit 1
```

The tag is resolvable; what is missing is the **byte comparison**. The root
commit is NoCowboy's own root, not a descendant of the upstream tag. Therefore
"forked at `ca721a26f`" in ADR-002 names *our* root commit, not an upstream
commit, and a claim of byte identity remains unsupported.

The manifest enforces this: `validateEngineManifest` rejects
`confidence = "verified"` unless `byteMatchEstablished = true`, and rejects the
converse (`packages/opencode/src/nocowboy/engine/manifest.ts:106-111`).

## 2. Ownership policy — own / shared platform / adapted

Machine definition: `DEFAULT_OWNERSHIP_MANIFEST` in
`packages/opencode/src/nocowboy/ownership/manifest.ts:38`; serialization:
`ownership-manifest.json`. Mapping is explicit:

| Policy bucket | Generator class | Where |
| --- | --- | --- |
| **own** | `owned` | `src/nocowboy/**`, `src/kilocode/**`, `test/nocowboy/**`, `packages/nocowboy-*/**`, `scripts/**`, `.nocowboy/**`, non-generated `docs/**` |
| **shared platform** | `adapted` (broad `packages/**`) | e.g. `src/cli/cmd/tui/**` |
| **adapted** | `adapted` + `callSites` | `session/prompt.ts`, `session/processor.ts`, `session/system.ts`, `tool/task.ts`, `tool/registry.ts`, `permission/*`, `agent/agent.ts` |
| **generated** | `generated` | `docs/ROADMAP.md`, `docs/CHANGELOG.md`, `docs/roadmap_implemented.json`, `docs/features/**`, `engine-manifest.json`, `ownership-manifest.json` |

"Shared platform" and "adapted" share the `adapted` class because both are
upstream code we do not own. The generator classifies ownership, not edit
history; the machine-readable discriminator is `callSites`. Class priority is
`generated > owned > adapted` (`manifest.ts:32`), so owned NoCowboy directories
win over the `packages/**` catch-all and generated outputs win over their
owned parent directories.

The rule, in one sentence: **feature code goes under
`packages/opencode/src/nocowboy/**` (`owned`); generic platform/render
primitives stay in shared upstream paths (`adapted`); shared-core call sites
are `adapted`, never `owned`; generated files are never hand-edited.**

### Worked example — the `tui-assembly` boundary

| Layer | Path | Class | Tracked files (TypeScript) |
| --- | --- | --- | ---: |
| Feature | `packages/opencode/src/nocowboy/cli/cmd/tui/**` | `owned` | 89 tracked files (89 TypeScript) |
| Platform | `packages/opencode/src/cli/cmd/tui/**` | `adapted` (shared) | 104 tracked files (68 TypeScript) |

Import direction is feature → platform only:

```
$ rg -n "@/nocowboy" packages/opencode/src/cli/cmd/tui -g '*.ts' -g '*.tsx'
$ echo $?
1
```

That is 0 matches. The platform tree is not forked, moved, or made to import
the feature tree.

## 3. Evidence

### Ownership manifest — sync and regeneration guardrail

```
$ bun run scripts/ownership-manifest.ts
✅ ownership-manifest.json written

$ bun run scripts/ownership-manifest.ts --check
✅ ownership manifest in sync: 11 owned, 22 adapted, 6 generated patterns, 7 call sites
```

Regeneration after the ADR produced **no diff** in `ownership-manifest.json`:
the policy required no class or pattern change. The JSON is not hand-edited;
the defining module is the source of truth.

### Engine manifest

```
$ bun run scripts/engine-manifest.ts --check
✅ engine manifest in sync: root ca721a26f9 (2026-06-19), upstream Kilo Code v7.3.46 (declared), 13 backports
```

### Tests and typecheck

```
$ cd packages/opencode
$ bun test test/nocowboy/ownership-manifest.test.ts test/nocowboy/engine-manifest.test.ts
 22 pass
 0 fail
 41 expect() calls
Ran 22 tests across 2 files.

$ bun run typecheck
$ tsgo --noEmit
# exit 0
```

A fresh worktree needs `bun install --frozen-lockfile --offline` and a
`packages/nutausik` build (`bun run build`), because `@nocowboy/nutausik/mcp`
resolves through the package's `dist/` export. This is a worktree setup
prerequisite, not a product change; `dist/` is not tracked.

### Full roadmap audit

```
$ bun run scripts/verify-roadmap.ts
📊 228/228 features passed (558/558 directives)

✅ All 228 done features verified.
```

## 4. Residual risk

- **Declared provenance can be read as verified.** The word "declared" is now
  explicit in the ADR and the manifest, and the validator refuses a `verified`
  confidence without a byte match. The byte comparison itself is still not
  established; that is an open fact, not a gap hidden by this ADR.
- **Shared platform vs adapted is prose + `callSites`, not a separate class.**
  The generator has three classes by design. A future need to distinguish
  platform from adapted in the machine-readable manifest is a schema change:
  edit the defining module and regenerate, never the JSON.
- **A structurally classified file can still be semantically misplaced** — for
  example, owned feature logic added inside an adapted shared-core file. The
  ownership gate cannot see intent; review and the feature-layer rule are the
  mitigation.
