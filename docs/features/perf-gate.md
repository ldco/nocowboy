# Perf gate — reproducible cold-start, TUI frame and tree RSS

Speed is a measured property, not a feeling. `scripts/perf-check.ts` spawns the
CLI a series of times, aggregates the runs (median + p95), and fails with a real
exit code when the recorded baseline is exceeded.

Two targets are measured **separately** and never averaged together:

| target | command |
| --- | --- |
| `source` | `bun run --conditions=browser packages/opencode/src/index.ts` |
| `compiled` | `packages/opencode/dist/<target>/bin/nocowboy` |

```bash
bun run perf:check          # gate against scripts/perf-baseline.json
bun run perf:baseline       # re-record the baseline on this runner
bun run perf:gate           # check, building the compiled target when missing
```

The raw runner is also callable:

```bash
bun run scripts/perf-check.ts --check
bun run scripts/perf-check.ts --check --targets source --runs 5 --warmup 1
bun run scripts/perf-check.ts --update-baseline
bun run scripts/perf-check.ts --check --build
```

`--build` runs `bun run --cwd packages/opencode script/build.ts --single`
when the compiled artifact is absent. Without `--build`, a missing binary is a
hard failure (`exit 2`), never a silent skip.

## Metrics

| metric | definition |
| --- | --- |
| `coldStartMs` | spawn → process exit for `--version` |
| `versionMs` | spawn → first byte of `--version` output (time-to-first-byte) |
| `tuiFrameMs` | spawn → first usable TUI frame marker (see below) |
| `rssMb` | peak RSS of the whole process tree during TUI startup |

RSS is sampled every 20 ms from `/proc/<pid>/status` on Linux (root + every
descendant), summed and reported as a peak. macOS falls back to
`ps -A -o pid=,ppid=,rss=`; Windows is an explicit unsupported failure.
A Bun `new Worker()` runs on the same PID, so the parent + worker share one RSS
figure; any child process (MCP server, indexing worker) is included through the
PPID walk.

## Ready marker (first *usable* frame)

The TUI emits exactly one line on stderr, only when `NOCOWBOY_PERF_READY=1`:

```
NOCOWBOY_READY {"event":"tui.ready","t_ms":2831.1,"pid":4242,"frame_id":2}
```

`src/nocowboy/perf/ready-marker.ts` owns the format and parser.
The component lives inside `<Show when={ready()}>` in
`src/cli/cmd/tui/app.tsx` and subscribes to the renderer's `frame` event, so the
marker fires after the ready subtree has been painted by the native renderer.
It cannot fire on the `StartupLoading` frame: that subtree does not exist until
plugins finish initialising. This replaces scraping ANSI and the PTY
handshake.

## Baseline and thresholds

`scripts/perf-baseline.json` is the source of truth. It records the runner
(platform, arch, CPU, Bun version), protocol (5 measured runs + 1 warmup) and
the measured distribution per target.

Thresholds are **derived from the baseline median**, not guessed:

- latency: `median * 1.5 + 50 ms` (50% + 50 ms headroom)
- RSS: `median * 1.2 + 16 MB` (20% + 16 MB headroom)

The gate compares the measured **median** with that threshold; p95 is printed
for the tail but a single scheduler hiccup does not fail a commit. A regression
above the threshold exits `1`. A missing runner match (different CPU/OS/Bun)
exits `2` because thresholds are only meaningful on the runner they were
recorded on; re-run `perf:baseline` after a hardware or Bun upgrade. Use
`--allow-runner-mismatch` only for a deliberate one-off check.

### Measured baseline — Linux x64, i7-12700H, Bun 1.3.14

Recorded 2026-11-02 with `--update-baseline --runs 5 --warmup 1`:

| target | metric | median | p95 | threshold |
| --- | --- | ---: | ---: | ---: |
| source | cold-start | 421 ms | 464 ms | 682 ms |
| source | `--version` | 421 ms | 464 ms | 682 ms |
| source | TUI frame | 4920 ms | 6375 ms | 7429 ms |
| source | tree RSS | 879.4 MB | 906.1 MB | 1071.3 MB |
| compiled | cold-start | 95 ms | 96 ms | 193 ms |
| compiled | `--version` | 93 ms | 95 ms | 190 ms |
| compiled | TUI frame | 2831 ms | 3281 ms | 4297 ms |
| compiled | tree RSS | 680.9 MB | 686.1 MB | 833.1 MB |

The starting hypothesis was `--version < 150 ms`, TUI frame `< 300 ms`,
RSS `< 150 MB`. The measured truth on this runner is different for the TUI
metrics: the compiled binary meets the version budget (93 ms), while the first
usable frame takes ~2.8 s and the tree peaks near 680 MB. The baseline gate
protects those real numbers; a fixed 300 ms / 150 MB guess would have failed
every build on day one and been disabled. When startup is improved, re-record
the baseline so the ratchet tightens.

## `--version` must not boot storage

`--version` is answered by yargs from the lazy command registry: the middleware
(telemetry, auth, database) is never reached. The harness enforces this
behaviour instead of trusting it: every `--version` run uses a pristine
sandbox (`HOME`, XDG dirs and `NOCOWBOY_DB` inside
`packages/opencode/.artifacts/perf/<target>/version`), then the runner scans
that sandbox for `*.db` / `*.sqlite*`. Any file is a hard failure. Current
baseline reports `versionSandboxDbFiles: []`.

Telemetry is inert in this tree (`@nocowboy/telemetry` is a no-op facade), so
the version path pays for neither network nor storage.

## Reproducibility

Each run uses an isolated sandbox, `NOCOWBOY_DISABLE_PROJECT_CONFIG=1`,
disabled model fetching, auto-update and LSP download, and a fixed inline
config (`mcp: {}`, indexing off). The TUI sandbox is reset per invocation; the
single warmup absorbs the one-time database migration, so measured runs start
from a warm database.

## Gate integration

- `bun run perf:check` is the blocking command a CI/gate chain calls.
- `bun run perf:gate` is the CI form that also builds a missing compiled
  binary.
- It is **not** in the pre-commit hook: a full check spawns 20 processes and,
  when the binary is absent, a full Bun build — seconds to minutes. Pre-commit
  already runs typecheck + quality + roadmap gates; perf belongs in CI or a
  nightly runner with the recorded hardware.
- `PERF_RESULT <json>` is printed as one machine-readable stdout line; the
  human table goes to stderr. Parse with
  `bun run perf:check 2>/dev/null | grep '^PERF_RESULT ' | cut -d' ' -f2- | jq`.

Exit codes:

| code | meaning |
| --- | --- |
| `0` | pass (or `--update-baseline` written) |
| `1` | threshold regression |
| `2` | missing dependency, missing baseline, runner mismatch, marker timeout, unexpected failure |

## Tests

```bash
cd packages/opencode
bun test test/nocowboy/perf/perf-metrics.test.ts
bun run typecheck
```

The tests cover aggregation (median, nearest-rank p95, empty input), threshold
derivation, baseline comparison (regression and missing target/metric), marker
format/parse/rejection, `/proc` and `ps` RSS parsing, descendant collection and
tree summation.
