# ADR-008: Independent harness — declared provenance and an ownership policy

**Status:** Accepted
**Date:** 2026-11-02
**Author:** NoCowboy Worker
**Related:** `engine-manifest.json`, `ownership-manifest.json`,
`packages/opencode/src/nocowboy/engine/manifest.ts`,
`packages/opencode/src/nocowboy/ownership/manifest.ts`,
`docs/features/tui-assembly.md`, `docs/features/adr-independent-harness.md`,
ADR-002 (hard fork), ADR-003 (upstream release audit)

## Context

ADR-002 established that NoCowboy is a hard fork and upstream is a patch
source, not a merge target. ADR-003 made upstream review recurring. Both rest
on an implicit claim — "we are no longer a clone" — that was never written
down as two separate, checkable statements:

1. **Provenance:** where the engine came from, and how much of that origin we
   can actually prove. This is recorded by `engine-manifest.json`, derived by
   `scripts/engine-manifest.ts`.
2. **Ownership:** which files we authored, which we adapt, and which are
   generated. This is recorded by `ownership-manifest.json`, the serialization
   of `packages/opencode/src/nocowboy/ownership/manifest.ts`.

Conflating the two produces two failure modes. A provenance claim drifts into
"we are byte-identical to tag X" when nobody checked, and an ownership claim
drifts into "everything under `src/nocowboy` is ours, everything else is
upstream's" when NoCowboy logic is in fact *called from* shared-core upstream
files. This ADR fixes both: provenance is **declared, not byte-verified**, and
ownership follows an explicit three-bucket policy that the generator already
encodes.

The dependency `tui-assembly` established the platform/feature boundary; that
boundary is the worked example below.

## Decision

The decision has two independent parts. Neither upgrades the other: ownership
is a property of the files we control, provenance is a property of the origin
we can prove.

### Part A — Provenance is declared, not byte-verified

The values below are read from `engine-manifest.json`. The file is **derived**
by `scripts/engine-manifest.ts` from git, `package.json` and
`backport-ledger.json`; it is not hand-written.

| Field | Value | Source |
| --- | --- | --- |
| `engine.name` | `NoCowboy` | `engine-manifest.json` |
| `engine.rootCommit` | `ca721a26f9942817652ee4cbc42bf76da7f5d638` | `engine-manifest.json`; also `git rev-list --max-parents=0 --max-count=1 HEAD` |
| `engine.rootCommitDate` | `2026-06-19` | `engine-manifest.json`; also `git show -s --format=%cs` on that commit |
| `upstream.project` | `Kilo Code` | `engine-manifest.json` |
| `upstream.url` | `https://github.com/kilo-org/kilocode.git` | `engine-manifest.json` |
| `upstream.declaredVersion` | `v7.3.46` | `engine-manifest.json`; constant at `scripts/engine-manifest.ts:35` |
| `upstream.declaredTagSha` | `f388b60ab579adef7cf1a6c022082100338d6450` | `engine-manifest.json`; constant at `scripts/engine-manifest.ts:36` |
| `upstream.byteMatchEstablished` | `false` | `engine-manifest.json`; constant at `scripts/engine-manifest.ts:96` |
| `provenance.kind` | `imported-snapshot` | `engine-manifest.json`; constant at `scripts/engine-manifest.ts:99` |
| `provenance.confidence` | `declared` | `engine-manifest.json`; constant at `scripts/engine-manifest.ts:100` |

`provenance.notes` records the reason verbatim:

> The fork was imported as a snapshot declaring Kilo Code v7.3.46. A
> byte-for-byte match between the snapshot and the upstream tag/SHA was NOT
> established, and there is no `.opencode-version` marker, so the origin is
> declared, not verified.

Two facts sharpen what "declared" means here, and both are reproducible in this
tree:

- The declared tag object is locally resolvable and points at the declared
  SHA: `git rev-parse v7.3.46` → `f388b60ab579adef7cf1a6c022082100338d6450`.
  The missing proof is the **byte comparison** between the imported snapshot
  and that tag, not the existence of the tag.
- The NoCowboy root commit is our own root, not a descendant of that tag:
  `git rev-list --left-right --count v7.3.46...ca721a26f` → `22185	1`. The
  snapshot was imported; upstream git ancestry was not preserved.
- No `.opencode-version` marker exists in the repo root (`ls -a | grep
  opencode-version` → no match, exit 1), matching the manifest note.

Rules that follow from this:

1. **"Declared" is the ceiling until the byte match is established.** A claim
   that the snapshot equals `v7.3.46` at `f388b60…` is not supported by this
   repository and must not be stated as fact.
2. **The manifest enforces the honesty.** `validateEngineManifest` rejects
   `provenance.confidence = "verified"` unless
   `upstream.byteMatchEstablished = true`, and rejects the converse
   (`packages/opencode/src/nocowboy/engine/manifest.ts:106-111`). The two
   fields are one claim and cannot disagree.
3. **Upgrade path.** To move to `verified`, establish a byte-for-byte match
   (or preserve an auditable ancestry/marker), set
   `upstream.byteMatchEstablished = true`, regenerate
   `engine-manifest.json` with `bun run scripts/engine-manifest.ts`, and
   change `provenance.confidence` in the same commit. Until then, ADR-002's
   "forked at `ca721a26f`" refers to *our* root commit, not to an upstream
   commit.

### Part B — Ownership policy: own / shared platform / adapted

The policy has three authorship buckets plus generated outputs. The generator
has three classes; the mapping is explicit, and two policy buckets deliberately
share one class:

| Policy bucket | Meaning | Generator class | Examples |
| --- | --- | --- | --- |
| **own** | NoCowboy authored and fully controls the file | `owned` | `packages/opencode/src/nocowboy/**`, `src/kilocode/**`, `test/nocowboy/**`, `packages/nocowboy-*/**`, `packages/nutausik/**`, `scripts/**`, `.nocowboy/**`, non-generated `docs/**` |
| **shared platform** | generic upstream platform/render code; we do not own it and should not fork it | `adapted` (the broad `packages/**` surface) | `packages/opencode/src/cli/cmd/tui/**` |
| **adapted** | an upstream file we edit to call NoCowboy logic; carries a NoCowboy marker and is a listed call site | `adapted` + `callSites` | `session/prompt.ts`, `session/processor.ts`, `session/system.ts`, `tool/task.ts`, `tool/registry.ts`, `permission/*`, `agent/agent.ts` |
| **generated** | output of a generator; never hand-edited | `generated` | `docs/ROADMAP.md`, `docs/CHANGELOG.md`, `docs/roadmap_implemented.json`, `docs/features/**`, `engine-manifest.json`, `ownership-manifest.json` |

**Why shared platform and adapted share the `adapted` class.** Both are
upstream code that we do not own. The generator's job is ownership, not edit
history, so it has no separate `platform` class. The machine-readable
discriminator between "shared platform" and "adapted" is `callSites`: a file
in `callSites` is an upstream file where NoCowboy logic is invoked, therefore
an adapted call site; a platform file that merely stays in place is adapted by
the broad `packages/**` pattern and is never a call site. The class priority is
`generated > owned > adapted` (`packages/opencode/src/nocowboy/ownership/manifest.ts:32`),
so an owned NoCowboy directory wins over the `packages/**` catch-all, and a
generated output wins over its owned parent directory.

Normative rules:

1. **Feature code lives under `packages/opencode/src/nocowboy/**` and is
   `owned`.** New NoCowboy behaviour goes there, not into a shared upstream
   file.
2. **Generic platform/render primitives stay in shared upstream paths and are
   `adapted` (shared platform).** The platform is not forked, moved, or
   duplicated per feature.
3. **Shared-core call sites are adapted, never owned.** `prompt.ts`,
   `processor.ts`, `system.ts`, `task.ts`, `registry.ts`, `permission/*` and
   `agent.ts` are upstream files; NoCowboy logic is called from them behind
   markers. Every one is listed in `callSites`, and
   `validateOwnershipManifest` requires each to classify as `adapted`
   (`packages/opencode/src/nocowboy/ownership/manifest.ts:163-169`).
4. **Generated files are never hand-edited.** Change the defining module, run
   the generator.
5. **A new path must classify.** `.husky/pre-commit` runs
   `bun run scripts/ownership-manifest.ts --check` (sync + valid) and
   `--check-staged` (every staged path has a class).

#### Worked example — the TUI boundary from `tui-assembly`

`docs/features/tui-assembly.md` assembled the TUI as one shared render platform
plus a NoCowboy feature layer (variant A). That boundary is exactly this
policy, instantiated:

| Layer | Path | Class | Tracked files (TypeScript) |
| --- | --- | --- | ---: |
| Feature (owned) | `packages/opencode/src/nocowboy/cli/cmd/tui/**` | `owned` | 89 tracked files (89 TypeScript) |
| Platform (shared) | `packages/opencode/src/cli/cmd/tui/**` | `adapted` | 104 tracked files (68 TypeScript) |

Import direction is strictly **feature → platform**:

```
$ rg -n "@/nocowboy" packages/opencode/src/cli/cmd/tui -g '*.ts' -g '*.tsx'
$ echo $?
1
```

Zero matches: the 104-file platform tree does not import the 89-file feature
tree. The feature layer, including its app assembly, routes, dialogs and
feature plugins, is `owned`; the render plumbing, config schema, generic
provider contexts and plugin runtime stay shared. Package imports such as
`@nocowboy/core` and `@nocowboy/plugin/tui` are foundation, not the feature
layer, and remain allowed (see `tui-assembly`).

The same rule applied to the shared core: `tool/registry.ts` is `adapted`, and
it *calls* the owned `@/nocowboy/tool/registry`; the dependency points from
adapted shared core into owned feature code, not the reverse.

### Keeping this ADR in sync with the generator

The policy above is normative prose; `DEFAULT_OWNERSHIP_MANIFEST` in
`packages/opencode/src/nocowboy/ownership/manifest.ts:38` is its
machine-readable definition. `ownership-manifest.json` is only its
serialization. The sync rule is one-directional:

1. Change the **defining module**, never `ownership-manifest.json` by hand.
2. Regenerate with `bun run scripts/ownership-manifest.ts`.
3. `bun run scripts/ownership-manifest.ts --check` must pass.

If this ADR and the module disagree, the module is what the gate enforces and
the ADR is wrong. That is intentional: the policy must be executable.

**This ADR required no class or pattern change.** The current manifest already
encodes the policy. The check output in this worktree is:

```
$ bun run scripts/ownership-manifest.ts --check
✅ ownership manifest in sync: 11 owned, 22 adapted, 6 generated patterns, 7 call sites

$ bun run scripts/ownership-manifest.ts
✅ ownership-manifest.json written
# re-running --check still passes; the regenerated file is byte-identical
```

## Consequences

**What becomes easier:**

- "Is this ours?" has one answer: consult `DEFAULT_OWNERSHIP_MANIFEST`
  (`owned` / `adapted` / `generated`), and for an upstream edit consult
  `callSites`.
- Provenance questions have one answer: `engine-manifest.json`, with
  `provenance.confidence` stating how far the origin is proven.
- The two records cannot silently drift: both have `--check` gates, and the
  ownership gate also blocks unclassified staged paths.

**What becomes harder:**

- The policy's "shared platform" and "adapted" buckets are distinguished in
  prose and by `callSites`, not by separate classes. A reader who wants a
  machine-distinguishable platform class must change the defining module and
  regenerate; that is a deliberate schema change, not a documentation edit.
- Adding a genuinely new top-level path now requires a class decision before
  the commit passes.

**Risks and mitigations:**

- 🟡 **Declared provenance read as verified.** Mitigated by the manifest's
  two-field invariant and by stating "declared" explicitly in this ADR and in
  `docs/reference/engine-manifest.md`.
- 🟡 **A file can be structurally classified yet semantically misplaced**
  (for example, owned feature logic added inside an `adapted` shared-core
  file). The class gate cannot see intent; review and the feature-layer rule
  (rule 1) are the mitigation.
- 🟡 **Ownership manifest class change** would invalidate the numbers above.
  The ADR names the defining module as the source of truth, so the fix is
  regenerate-and-update, never hand-edit the JSON.

## Revisit triggers

1. A byte-for-byte provenance match (or a preserved ancestry/marker) is
   established — then `byteMatchEstablished` and `provenance.confidence` may
   change together.
2. A new top-level path does not fit `owned` / `adapted` / `generated`.
3. The platform/feature boundary moves (a future `tui-assembly`-style split).
4. A need arises for a machine-distinguishable platform class.

## References

- `docs/adr/002-upstream-sync-strategy.md` — hard fork posture
- `docs/adr/003-upstream-release-audit-process.md` — recurring upstream audit
- `engine-manifest.json`, `scripts/engine-manifest.ts`,
  `packages/opencode/src/nocowboy/engine/manifest.ts`
- `ownership-manifest.json`, `scripts/ownership-manifest.ts`,
  `packages/opencode/src/nocowboy/ownership/manifest.ts`
- `docs/features/tui-assembly.md` — the worked platform/feature boundary
- `docs/reference/engine-manifest.md`, `docs/reference/ownership-manifest.md`
- Feature summary: `docs/features/adr-independent-harness.md`
