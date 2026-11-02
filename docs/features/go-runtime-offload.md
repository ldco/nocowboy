# Go/Rust offload — measured decision (v1.9.0)

Decision record for roadmap item `go-runtime-offload`. ADR:
[`docs/adr/007-go-runtime-offload.md`](../adr/007-go-runtime-offload.md).
Spike evidence: [`docs/adr/spikes/007-go-runtime-offload/`](../adr/spikes/007-go-runtime-offload/README.md).

**Outcome: reject the TUI render-core rewrite, defer the indexing sidecar.**
No production code was written or merged. The item is a decision item.

## 1. Measured baseline

Source of truth: `scripts/perf-baseline.json` (2026-11-02, Linux x64,
i7-12700H, Bun 1.3.14, 5 runs + 1 warmup). Thresholds are derived from the
median: latency `median * 1.5 + 50 ms`, RSS `median * 1.2 + 16 MB`
(`docs/features/perf-gate.md`, "Baseline and thresholds").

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

Two facts constrain the decision:

1. **There is no indexing metric.** `perf-check.ts` measures startup
   milestones and tree RSS only, and its TUI target explicitly disables
   indexing (`scripts/perf-check.ts:195`). No index CPU, wall time or RSS is
   recorded.
2. **`tuiFrameMs` is not a render metric.** It is spawn → the `tui.ready`
   marker, which fires after the plugin/startup subtree is painted
   (`docs/features/perf-gate.md`, "Ready marker"). It has no per-frame
   breakdown and no CPU profile backs it.

## 2. Live re-run in this worktree

A fresh worktree has no `node_modules`; the gate needs
`bun install --frozen-lockfile --offline` first. Then:

```
bun run scripts/perf-check.ts --check --targets source --runs 3 --warmup 1
```

| metric | median | p95 | threshold | status |
| --- | ---: | ---: | ---: | --- |
| coldStartMs | 618.5 ms | 635.5 ms | 682 ms | pass |
| versionMs | 617.0 ms | 623.6 ms | 682 ms | pass |
| tuiFrameMs | **10130.1 ms** | 11438.9 ms | 7429 ms | **FAIL** |
| rssMb | 1008.6 MB | 1020.5 MB | 1071.3 MB | pass |

`PERF_RESULT` line: `"ok":false`,
`"failures":["source tuiFrameMs 10130.1 > 7429"]`. Raw output is committed at
`docs/adr/spikes/007-go-runtime-offload/raw/perf-check-source.log`.

The compiled target was not re-measured: `packages/opencode/dist` does not
exist in this worktree and building it was outside the spike time-box. Its
number above is the recorded baseline.

This single check is diagnostic, not the gate of record — the threshold is
calibrated for the 5-run reference baseline and this workstation was loaded
(startup medians are ~1.5× the recorded ones). The red covers the whole startup
path with no phase breakdown, so calling it a render-core problem would be a
guess.

## 3. Spike — method and results

Ran against product code read-only. Scripts, Go source and raw logs are
committed under `docs/adr/spikes/007-go-runtime-offload/`; nothing there is
imported by product code or part of a build target. Rollback: delete that
directory.

### S1 — Go sidecar IPC cost

Minimal Go program (JSON over stdio, 4.0 MB binary):

| measurement | n | median | p95 |
| --- | ---: | ---: | ---: |
| spawn per call | 50 | 2.31 ms | 4.47 ms |
| persistent daemon per call | 1000 | 0.02 ms | 0.10 ms |

A process per operation is too expensive for a frame loop; a persistent daemon
makes the boundary itself negligible. IPC is therefore not the blocker — the
question is only whether there is CPU work worth moving.

### S2 — indexing parser cost

`buildAstGraph` (`packages/opencode/src/nocowboy/knowledge-graph/ast.ts:77`)
parses each file twice and reaches `loadRequiredLanguageParsers([filePath])`
per file (`packages/nocowboy-indexing/src/tree-sitter/ast.ts:79`,
`packages/nocowboy-indexing/src/tree-sitter/index.ts:138`). That function builds a new `Parser` and
compiles a new `Query` on every call
(`packages/nocowboy-indexing/src/tree-sitter/languageParser.ts:311-351`;
construction at `:344-345`).

Same 200 files (1.66 MiB) in the same order for both paths:

| path | files | total | median/file | throughput |
| --- | ---: | ---: | ---: | ---: |
| per-call entrypoint (`parseSourceCodeDefinitionsForFile`) | 200 | 13881 ms | 65.54 ms | 0.12 MiB/s |
| construction only (`loadRequiredLanguageParsers`, no parse) | 50 | — | 45.41 ms | — |
| reused parser + query (`parse` + `captures`) | 200 | 1049 ms | 1.79 ms | 1.58 MiB/s |

- Construction is **69 %** of the per-call median (45.41 ms of 65.54 ms).
- Ratio of medians: **36.7×**; ratio of totals: **13.2×**. Both are stated
  because tails differ (one-time WASM loads and per-file outliers sit in the
  totals); the median is the like-for-like per-file figure.
- The paths do not do identical work — the entrypoint also turns captures into
  formatted definitions — so this is not a claim that caching makes the
  entrypoint exactly 36.7× faster. It locates the cost.

**Mechanism:** parse + captures over WASM is 1.79 ms/file; rebuilding the
`Parser` and `Query` per call is 45.41 ms/file. The cost is the JS binding's
per-call setup, not the grammar runtime, and it is removable by caching.

End-to-end, `packages/nocowboy-indexing/src` (85 files):

```
buildAstGraph: 85 files, 685 nodes, 1435 edges, total=10746 ms, 126.4 ms/file
```

126.4 ms/file matches two per-call passes (2 × 65.54 = 131 ms/file) plus graph
bookkeeping. Extrapolated with `git ls-files '*.ts'` (2206 tracked `.ts` files,
13.6 MiB): ~279 s for a full `buildAstGraph`; the construction term over two
passes is ~91 ms/file (~200 s), so the removable majority is in TypeScript.

### Not measured

- The post-fix entrypoint and `buildAstGraph` (cache in place) — needs the code
  change, out of scope here.
- CPU profile of the TUI (`bun --cpu-prof`): no artifact exists and none was
  produced inside the time-box.
- Indexing wall/CPU/RSS as a gate target: the harness has no such target.
- The compiled target on this workstation: no binary in the worktree.

## 4. Decision

| scope | decision | reason |
| --- | --- | --- |
| TUI render core | **REJECT** offload | Only evidence is startup → first frame; OpenTUI 0.4.1 is a TypeScript layer on a native Zig core; replacing the Solid/OpenTUI seam is a rewrite, not an offload; no per-frame profile |
| Indexing | **DEFER** sidecar | 45.41 of 65.54 ms/file is per-call `Parser`/`Query` construction; parse + captures is 1.79 ms/file; already runs in a `Worker`; embeddings are provider API calls a sidecar cannot remove (share unmeasured); no indexing gate metric exists |
| Agent loop | out of scope | LLM-network bound |

No Go/Rust code, build target or dependency was added. The spike scripts are
evidence under `docs/adr/spikes/`, not product code.

## 5. Owner and revisit triggers

**Owner:** the maintainer of `scripts/perf-check.ts` / the performance gate.

The numeric triggers are judgment thresholds, not measurements. Revisit when
any of the following holds:

- **Indexing:** an indexing target exists in `perf-check` (wall, CPU, tree
  RSS), and with parser reuse it still exceeds **60 s / 1000 files** on the
  reference runner, or parser CPU is **> 30 %** of indexing CPU → time-boxed
  Go/Rust native-tree-sitter sidecar spike.
- **Render:** a per-frame profile (p95 frame time over a large session) shows
  **> 50 %** of frame time in the JS/Solid renderer rather than startup or I/O.
- Either trigger requires a fresh baseline on the reference runner first.

## 6. Risks

- Deferring may hide a longer-term need — mitigated by numeric triggers.
- A parser-cache fix invalidates the current numbers — re-baseline after it.
- A sidecar needs supervision, IPC failure handling and cross-platform
  packaging; only a persistent daemon is viable (~2.3 ms per spawn vs 0.02 ms).
- Native grammars must match today's 28 registered language grammars or
  indexing silently loses languages — a product risk the sidecar path would
  have to fund.

## 7. Reproduction

```bash
# gate against scripts/perf-baseline.json (read-only; does NOT rewrite it)
bun run scripts/perf-check.ts --check --targets source --runs 3 --warmup 1

# re-record the baseline (reference runner only; rewrites perf-baseline.json)
bun run scripts/perf-check.ts --update-baseline --runs 5 --warmup 1

# spike evidence (from the repository root)
go build -o docs/adr/spikes/007-go-runtime-offload/sidecar docs/adr/spikes/007-go-runtime-offload/sidecar.go
bun run docs/adr/spikes/007-go-runtime-offload/s1-sidecar-ipc.ts
bun run docs/adr/spikes/007-go-runtime-offload/s2-parser-cost.ts .
bun run docs/adr/spikes/007-go-runtime-offload/s3-ast-graph.ts .
```

The committed logs under
`docs/adr/spikes/007-go-runtime-offload/raw/` are the raw output of those
commands on the workstation described above. The repository diff for this item
is documentation plus those evidence scripts.
