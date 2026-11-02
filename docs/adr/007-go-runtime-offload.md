# ADR-007: Go/Rust offload — reject the TUI render-core rewrite, defer the indexing sidecar

**Status:** Accepted
**Date:** 2026-11-02
**Author:** NoCowboy Worker
**Related:** `docs/features/perf-gate.md`, `docs/features/go-runtime-offload.md`,
spike evidence `docs/adr/spikes/007-go-runtime-offload/`,
roadmap item `go-runtime-offload` (v1.9.0)

## Context

The roadmap item is a decision item, not an implementation item: decide whether
to move the TUI render core or the indexing pipeline to Go/Rust, based on a
profile, with a rollback-able spike. The guardrail is explicit — **no profile,
no start**.

Scope is limited to two candidates:

- **TUI render core** (OpenTUI + SolidJS).
- **Indexing** (CPU-heavy sidecar candidate).

The agent loop is out of scope: its latency is dominated by the LLM network.

This ADR records what was measured, what was not measurable in this
environment, the spike that was run, and the resulting decision. Every number
below is either read from `scripts/perf-baseline.json` or reproduced by the
committed spike under `docs/adr/spikes/007-go-runtime-offload/`, whose raw
output is in that directory's `raw/`. Numbers that are judgment calls rather
than measurements are labelled as such.

## Evidence — measured, with source

### Recorded baseline

`scripts/perf-baseline.json`, recorded 2026-11-02 on Linux x64 / i7-12700H /
Bun 1.3.14, 5 measured runs + 1 warmup:

| target | metric | median | p95 | threshold |
| --- | --- | ---: | ---: | ---: |
| source | cold start | 421.5 ms | 464.2 ms | 682 ms |
| source | `--version` | 421.2 ms | 464.1 ms | 682 ms |
| source | TUI first frame | 4919.6 ms | 6374.7 ms | 7429 ms |
| source | tree RSS | 879.4 MB | 906.1 MB | 1071.3 MB |
| compiled | cold start | 95.1 ms | 95.8 ms | 193 ms |
| compiled | `--version` | 93.4 ms | 95.0 ms | 190 ms |
| compiled | TUI first frame | 2831.1 ms | 3281.2 ms | 4297 ms |
| compiled | tree RSS | 680.9 MB | 686.1 MB | 833.1 MB |

Thresholds are derived from the median (`median * 1.5 + 50 ms`, RSS
`median * 1.2 + 16 MB`, per `docs/features/perf-gate.md`), so all recorded
baselines pass their own gate by construction.

**The baseline contains no indexing metric.** `perf-check.ts` measures startup
milestones (`coldStartMs`, `versionMs`, `tuiFrameMs`) and tree RSS. The TUI
target even disables indexing (`indexing: { enabled: false }`,
`scripts/perf-check.ts:195`). There is no measurement of index CPU time, index
wall time, parser throughput, or indexing RSS.

**There is no CPU profile artifact in the tree.** A search for
`cpu-prof`/`CPUProfile`/`profile` in `scripts/` and the root `package.json`
returns nothing. `tuiFrameMs` is a single wall-clock milestone
(spawn → `tui.ready`), not a per-frame render time; `tui.ready` fires after the
plugin/startup subtree is painted, so it includes startup work that is not
render.

### Live re-run in this worktree

A fresh worktree has no `node_modules`; the gate needs
`bun install --frozen-lockfile --offline` before it can run. The check then
runs with a shortened protocol (`--runs 3 --warmup 1` instead of the baseline's
5+1) on this workstation:

```
bun run scripts/perf-check.ts --check --targets source --runs 3 --warmup 1
```

| metric | measured median | p95 | threshold | status |
| --- | ---: | ---: | ---: | --- |
| coldStartMs | 618.5 ms | 635.5 ms | 682 ms | pass |
| versionMs | 617.0 ms | 623.6 ms | 682 ms | pass |
| tuiFrameMs | **10130.1 ms** | 11438.9 ms | 7429 ms | **FAIL** |
| rssMb | 1008.6 MB | 1020.5 MB | 1071.3 MB | pass |

`PERF_RESULT` reported `"ok":false`,
`"failures":["source tuiFrameMs 10130.1 > 7429"]`. Raw output:
`docs/adr/spikes/007-go-runtime-offload/raw/perf-check-source.log`.

This is a diagnostic single check, not the gate of record: the threshold is
calibrated for the 5-run reference baseline, and this workstation was under
load during the spike (startup medians are ~1.5× the recorded ones). Run-to-run
spread matters; the decision below therefore does not hinge on the exact
milliseconds.

The compiled target was **not** re-measured: `packages/opencode/dist` does not
exist in this worktree, and building it was outside the spike time-box. Its
number above is the recorded baseline.

The red is real for this environment, but it does **not** identify the render
core as the cause: the metric opens the whole TUI startup path and there is no
phase breakdown. Attributing it to OpenTUI/SolidJS would be a guess, which the
guardrail forbids.

## Spike

The spike ran against product code read-only. Its scripts, the Go source and
the raw logs are committed under `docs/adr/spikes/007-go-runtime-offload/` as
evidence; nothing there is imported by product code or wired into a build
target. Rollback is deleting that directory — there is no runtime surface to
revert.

Run conditions: 2026-11-02, same workstation as above (i7-12700H, Bun 1.3.14),
`node_modules` installed, no other intentional load. Absolute numbers move with
load; the proportions are the point and the raw logs are committed.

### S1 — cost of the Go sidecar IPC boundary

A small Go program (34 lines, `sidecar.go`; `go build` produces a 4.0 MB binary)
answers a JSON request over stdio with a trivial computation.

```
sidecar spawn-per-call (go, JSON over stdio): n=50 median=2.31ms p95=4.47ms
sidecar persistent per-call IPC:              n=1000 median=0.02ms p95=0.10ms
```

A per-operation process spawn costs ~2.3 ms and is unusable for a render loop;
a persistent daemon makes the IPC boundary itself negligible (0.02 ms). So IPC
cost is not the blocker. The blocker is whether there is CPU work worth moving.

### S2 — indexing parser cost (the actual hot path)

`buildAstGraph` (`packages/opencode/src/nocowboy/knowledge-graph/ast.ts:77`)
parses every source file twice, calling `parseDefinitionsForFile` and
`parseCallEdgesForFile`. Both reach `loadRequiredLanguageParsers([filePath])`
per file (`packages/nocowboy-indexing/src/tree-sitter/ast.ts:79`,
`packages/nocowboy-indexing/src/tree-sitter/index.ts:138`), and that function constructs a **new `Parser`
and compiles a new `Query` on every call**
(`packages/nocowboy-indexing/src/tree-sitter/languageParser.ts:311-351`;
construction at `:344-345`).

Measurement (`s2-parser-cost.ts`), same 200 files (1.66 MiB) in the same order
for both paths, `packages/opencode/src`:

| path | files | total | median/file | throughput |
| --- | ---: | ---: | ---: | ---: |
| per-call entrypoint (`parseSourceCodeDefinitionsForFile`) | 200 | 13881 ms | 65.54 ms | 0.12 MiB/s |
| construction only (`loadRequiredLanguageParsers`, no parse) | 50 | — | 45.41 ms | — |
| reused parser + query (`parse` + `captures`) | 200 | 1049 ms | 1.79 ms | 1.58 MiB/s |

- The construction term is **69 %** of the per-call entrypoint median
  (45.41 ms of 65.54 ms).
- Ratio of medians (per-call / reused): **36.7×**.
  Ratio of totals: **13.2×**. Both are reported because the tails differ —
  the total includes one-time WASM grammar loads and per-file outliers, while
  the median is the like-for-like per-file figure. The decision does not depend
  on which ratio is quoted.
- The two paths do **not** do identical work: the entrypoint additionally
  processes captures into definitions and formats them. The comparison is
  therefore not a claim that caching the parser makes the entrypoint exactly
  36.7× faster; it isolates where the time goes.

**Mechanism, stated narrowly:** the WASM grammar itself is fast (1.79 ms/file
for parse + captures), while the per-call `Parser`/`Query` construction is
45.41 ms/file. The dominant cost is the JS binding rebuilding its parser and
query per file, not the language runtime. That term is removable by caching in
TypeScript.

End-to-end (`s3-ast-graph.ts`), on `packages/nocowboy-indexing/src` (85 files):

```
buildAstGraph: 85 files, 685 nodes, 1435 edges, total=10746 ms, 126.4 ms/file
```

126.4 ms/file is consistent with two per-call passes (2 × 65.54 = 131 ms/file)
plus graph bookkeeping. Extrapolated with `git ls-files '*.ts'` (2206 tracked
`.ts` files, 13.6 MiB), a full `buildAstGraph` over the repository is ~279 s on
this path. The construction term over two passes is ~91 ms/file (~200 s), i.e.
the removable part is the majority of the cost.

### What was not measured

- The **post-fix** entrypoint and `buildAstGraph` (parser/query cache in
  place): that needs the code change, which is out of scope for this decision
  item. Only the constituent costs are measured.
- A profiling run (`bun --cpu-prof`) of the TUI: not available in the
  repository and not produced inside the time-box. Without it no phase can be
  blamed.
- Indexing CPU/RSS as a `perf-check` target: the harness has no such target,
  so there is no threshold and no owner metric to gate a sidecar against.
- The `compiled` target on this workstation: no binary in the worktree, not
  built inside the time-box.

## Decision

### 1. TUI render core — **REJECT** the Go/Rust offload

- The only recorded evidence is spawn → first usable frame. It measures startup,
  not frame rendering. A renderer rewrite cannot be justified by it.
- OpenTUI is already native: `@opentui/core` 0.4.1 describes itself as "a
  TypeScript library on a native Zig core". The JS layer is SolidJS
  reconciliation and terminal layout. Replacing it with Go would mean
  reimplementing the Solid/OpenTUI seam, not moving a leaf function — the
  months-long path the roadmap explicitly rules out.
- No per-frame profile shows renderer time as the bottleneck.

### 2. Indexing — **DEFER** the Go/Rust sidecar

- The measured red is genuine: 126.4 ms/file end-to-end, ~279 s for the
  tracked `*.ts` tree.
- But the spike shows the red is **self-inflicted**: 45.41 ms of the 65.54 ms
  per-call median is `Parser`/`Query` construction, and the actual parse +
  capture is 1.79 ms/file. Reusing the compiled query removes the dominant
  term. That is a TypeScript fix measured in hours, not a sidecar measured in
  months.
- Indexing already runs off the main thread (`new Worker()` at
  `packages/opencode/src/nocowboy/indexing-worker-client.ts:69`). Embeddings go
  through provider APIs (`packages/nocowboy-indexing/src/indexing/embedders/`:
  OpenAI, Gemini, Mistral, Voyage, OpenRouter, …; Ollama is the local
  exception), and a Go sidecar would not remove that network work. Its share of
  wall time was **not measured** here, so this argues against the sidecar's
  expected return; it is not a measurement.
- Guardrail: there is still no indexing metric or threshold in `perf-check`,
  so a sidecar cannot be accepted against evidence even if it were attractive.

### 3. No Go/Rust implementation is merged

The item is a decision item. No production code changes, no build target, no
new dependency. The spike's scripts live only under `docs/adr/spikes/` as
reproducible evidence; they are not part of the product.

## Owner and revisit triggers

**Owner:** the maintainer of `scripts/perf-check.ts` / the performance gate
(currently the NoCowboy maintainer).

The numeric triggers below are **judgment thresholds**, not measurements: they
are set where a sidecar's lifecycle cost stops being obviously larger than the
remaining TypeScript cost.

Revisit when **any** of these is true:

1. **Indexing:** after the parser-reuse fix, `perf-check` gains an indexing
   target (wall time, CPU time, tree RSS). If, with parsers reused, indexing
   still exceeds **60 s per 1000 source files** on the reference runner, or
   parser CPU is **> 30 %** of total indexing CPU, start a time-boxed Go/Rust
   native-tree-sitter sidecar spike under the same rollback rules.
2. **Render:** a per-frame profile exists (p95 frame time over a large session)
   and attributes **> 50 %** of frame time to the JS/Solid renderer rather than
   startup or I/O. Until then, no proposal is evidence-based.
3. Either trigger must be recorded with a new baseline on the reference runner
   before work starts.

## Consequences

- The next highest-ROI performance change is the parser/query cache, not a
  language port. It should become its own roadmap item.
- `perf-check` needs an indexing target before any future sidecar decision; the
  absence is now an explicit gap, not a silent one.
- This worktree's live gate is red on `tuiFrameMs` under workstation load while
  the other three metrics pass; the recorded 5-run baseline remains the gate of
  record on the reference runner.

## Risks

- **Deferring the sidecar hides a long-term need.** Mitigated by concrete
  numeric triggers above and by requiring a new baseline.
- **A parser-cache fix changes the measurements** that any future decision would
  rest on. Mitigated by re-recording the baseline after the fix.
- **A sidecar adds lifecycle cost** (process supervision, IPC failure modes,
  cross-platform packaging). The spike shows spawn-per-call is ~2.3 ms and a
  persistent daemon is 0.02 ms, so only a daemon design is viable — and it must
  prove a CPU win larger than its operational cost.
- **Platform coverage:** native tree-sitter grammars would have to match the
  current 28 registered language grammars in `languageParser.ts` (WASM
  grammars), or indexing silently loses languages. This is a product risk the
  sidecar path would have to fund.
