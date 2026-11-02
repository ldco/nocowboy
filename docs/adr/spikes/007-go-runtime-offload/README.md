# Spike evidence — ADR-007 (Go/Rust offload)

Reproducible evidence for
[ADR-007](../../007-go-runtime-offload.md) and
[`docs/features/go-runtime-offload.md`](../../../features/go-runtime-offload.md).

These are **evidence artifacts, not product code**. Nothing here is imported by
the product, wired into a build target, or run in CI. They exist so every
number in the ADR can be re-derived instead of trusted.

## Files

| file | what it measures |
| --- | --- |
| `s1-sidecar-ipc.ts` + `sidecar.go` | cost of a Go sidecar boundary: spawn per call vs persistent daemon |
| `s2-parser-cost.ts` | per-call loader vs reused parser/query, plus the construction term alone |
| `s3-ast-graph.ts` | end-to-end `buildAstGraph` on one package, product code read-only |
| `raw/` | raw stdout of each script and of the perf gate check |

## Run

From the repository root, with dependencies installed
(`bun install --frozen-lockfile --offline` in a fresh worktree):

```bash
go build -o docs/adr/spikes/007-go-runtime-offload/sidecar docs/adr/spikes/007-go-runtime-offload/sidecar.go
bun run docs/adr/spikes/007-go-runtime-offload/s1-sidecar-ipc.ts
bun run docs/adr/spikes/007-go-runtime-offload/s2-parser-cost.ts .
bun run docs/adr/spikes/007-go-runtime-offload/s3-ast-graph.ts .

# the perf gate check quoted in the ADR (read-only against perf-baseline.json)
bun run scripts/perf-check.ts --check --targets source --runs 3 --warmup 1
```

The `sidecar` binary is a local build output and is git-ignored. Absolute
timings move with machine load; the ADR quotes the proportions together with
the raw logs, not as stable constants.

Rollback for the whole spike: delete this directory.
