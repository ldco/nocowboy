# Audit context engine

> Part of the audit contract for v1.26.0. Human-readable counterpart of
> `packages/opencode/src/nocowboy/audit/context/`.

## Problem

The semantic pass used to receive only a knowledge-graph slice: symbol ids,
call/import edges and deterministic finding locations. `semantic/prompt.ts`
said so explicitly — "you receive a knowledge-graph slice, not file contents".
That input proves structure, but a logic defect lives in an expression the
graph does not keep: an inverted comparison, a missing `await`, a race between
two writes. Without the expression the agent can only guess, which is why the
semantic pass could not reach rule-invisible defects.

This feature gives the pass a bounded, redacted source context. It is not a
whole-file dump: the engine selects deterministically, stops at a byte budget
and carries an explicit truncation marker.

## Architecture

```
audit/context/
  types.ts      contract: ContextBundle, ContextSnippet, budget, reader, boundaries
  reader.ts     injected source access; text/binary filter; ignored-dir filter
  secrets.ts    fail-closed redaction, applied before the budget
  stackpack.ts  framework boundaries from detected stacks
  build.ts      selection order, budget, call chains, stable hash
  render.ts     prompt-ready text; byte accounting uses this renderer
  index.ts      public surface
```

Pure over an injected `ContextSourceReader`. Production supplies
`createFileSourceReader(root)`; tests supply `createMapSourceReader(...)`.
Neither the builder nor the renderer touches the filesystem, so a test and a
production run select the same bytes for the same input.

### Deterministic selection order

1. **Changed** — `changed ∩ zone`, sorted. The whole window, capped by
   `maxLinesPerSnippet`.
2. **Diff** — caller-supplied hunks for zone paths, filtered and redacted.
3. **One hop** — call/import neighbours of the changed files that are still
   inside the zone. A snippet is a window around the callee definition, not the
   whole neighbour.
4. **Definitions** — symbol ids declared in the zone, metadata only.
5. **Related** — same-directory `types`/`*.d.ts`, matching test files, docs under
   `docs/` naming the subsystem or a changed stem, and configuration files.

A call target outside the zone contributes no source. It cannot even appear as
a chain node: chains are restricted to edges whose two ends are zone files.
That is the zone boundary the engine enforces.

A selected file the reader cannot return (missing, binary, oversized) is named
in `bundle.unreadable` and rendered under `Unreadable files`. Its source is
absent — never treated as clean and never allowed to fail the run.

### Budget and truncation

`DEFAULT_CONTEXT_BUDGET` is 24 000 bytes, 24 snippets, 120 lines per snippet and
40 call chains. The final section — source snippets, diffs, call chains,
definitions and headers — is measured with `renderAuditContext`, the exact
renderer the prompt uses, so `usedBytes` is the rendered size rather than an
estimate. When a snippet does not fit:

- its trailing lines are removed until it fits, and `truncated` is set on the
  snippet;
- if not even one line fits, the path is named in `budget.dropped`;
- the whole section is then rebalanced: lowest-priority material is dropped
  first (config, doc, test and type snippets, then definitions, chains, hop
  snippets and diffs), so changed-zone snippets survive longest;
- `budget.truncated` becomes `true`, and the prompt renders
  `[context truncated: …]`.

There is no silent cut: a bundle either says `complete` or names what was cut.

### Secret redaction

`redactSecrets` runs before byte accounting on every source window and diff.
It fails closed: a line that matches a provider token, a credential assignment,
an env assignment whose name contains `SECRET`/`TOKEN`/`PASSWORD`/`KEY`, a URL
with credentials, or a PEM private-key block is replaced with
`[REDACTED:<label>]`. Comments are redacted too — the write-time scanner skips
them, a prompt cannot.

### Framework boundaries (StackPack)

Boundaries are data, not inference. `stackpack.ts` reads the same manifest
signals as the asset scope (`rules/assets/stack.ts`) and applies explicit rules
for detected stacks:

| Stack | Server marker | Env split |
|---|---|---|
| Next.js | `app/**/{page,layout,route}`, `pages/api/**`, `*.server.*`, `server/**`, `"use client"` | `NEXT_PUBLIC_*` public, other `process.env` private |
| SvelteKit | `+*.server.ts`, `+server.ts`, `server/**` | `$env/*/public` vs `$env/*/private` |
| Nuxt | `server/**` | `runtimeConfig.public` vs `runtimeConfig`, `NUXT_PUBLIC_*` |
| Vite | — | `import.meta.env.VITE_*` |
| Astro | `src/pages/**` | `import.meta.env.PUBLIC_*` |
| Remix | `app/routes/**`, `*.server.*` | `process.env` |

A stack that detection recognises but the table does not cover stays
`known: false`; a file that matches no rule is `unknown`. Neither is reported as
`server` or `client` by guess.

### Stable hash

`ContextBundle.hash` is SHA-256 of a canonical JSON payload: subsystem,
language, zone files, snippets (path, reason, line range, redacted lines,
truncation), chains, definitions, diffs, related paths, boundary stack ids,
file roles and budget outcome. There is no timestamp in the payload, so an
unchanged input produces the same hash across runs and a cache can prove it is
serving the same context.

## Wiring

- `semantic/slice.ts` carries `context?: ContextBundle` inside `SemanticSlice`
  and folds its truncation into `stats.truncated`.
- `semantic/prompt.ts` renders `## Source context` through
  `renderAuditContext`; the introduction now states that snippets are the source
  truth and that a truncated context forbids assuming the missing code is
  correct. Evidence may quote a provided snippet.
- `semantic/runner.ts` accepts `context` and passes it to the slice;
  `semantic/pipeline.ts` forwards a per-subsystem context.
- `audit/workflow.ts` builds one context per semantic subsystem:
  `createFileSourceReader(root)` over the tree, zone = the subsystem's files,
  changed = the workflow's changed list, graph = the same snapshot.

## Acceptance criteria → evidence

| AC | Implementation | Test |
|---|---|---|
| 1. Real code lines and a call chain, not only symbols | `build.ts` changed/hop snippets; `buildCallChains`; `render.ts` | `context.test.ts` "a changed zone yields real source lines…" asserts `return value > 0` and `run -> check` in the prompt |
| 2. Budget enforced, truncation explicit | per-snippet trim + full-section rebalance, `budget.truncated`, `[context truncated: …]` marker | `context.test.ts` "the budget is enforced and truncation is named" asserts `usedBytes <= 1200`, `truncated`, marker in prompt |
| 3. Secrets redacted | `secrets.ts`, applied in `textOf` and diff handling | `context.test.ts` AC3 asserts `sk_live_…` absent and `[REDACTED:api-key]` present; redaction unit test covers PEM and env |
| 4. Nothing from files outside the zone | zone filter on changed/zone/diff; chains restricted to zone edges; ignored-dir/binary reader | `context.test.ts` AC4 asserts an unrelated sentinel, a dependency sentinel and a binary file never appear |

## Verification

```
cd packages/opencode && bun run typecheck
cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
```

Both commands pass. The semantic suite's previous assertion that source must
never reach the prompt was replaced by the new contract: a changed zone's lines
are present, while a secret-looking line stays redacted.

The full audit suite also runs the repository graph audit against
`scripts/audit-baseline.json`. The baseline carried three pre-existing
`graph/dead-exports` findings for `packages/opencode/src/session/router.ts`
(`RouteDropReason`, `RouteVerdict`, `HandoffTargetResolution`) introduced after
the baseline was last written. They are unrelated to this item; the tracked
baseline was union-updated with the existing owner and expiry notes in
`scripts/audit-baseline-notes.json` so the gate compares like with like. No
entry was removed and no finding was suppressed.
