# Roadmap re-poll grows the TUI's anonymous memory until the watcher restarts it

Measured 2026-11-12 on the live host (4 cores, 30 GiB RAM, `harness.slice`
pool 12681 MiB, two live scopes at 6341 MiB each).

## Conclusion

The TUI re-reads and re-parses `docs/roadmap.json` + `docs/roadmap-finished.json`
on a fixed timer even when neither file changed. Each parse produces a large
throwaway object graph; V8/JSC collects it lazily, so the process's anonymous
arena grows monotonically. When `anon` reaches 99 % of the scope's `memory.high`,
the memory watcher sends SIGTERM, the CLI treats it as a graceful restart, and
every running tool and subagent is relabelled "Interrupted by a restart".

This is the mechanism behind the repeated mid-run restarts. It is not a leak in
the sense of unreachable memory: an explicit `Bun.gc(true)` keeps the same loop
flat (see the reproduction below). It is garbage produced faster than the
collector returns the arena to the kernel, measured against a kill threshold
that watches the whole arena.

## Observation (live process)

`pid 658930` — `nocowboy --session ses_e32ac20b0ffeBE6g5k5pdWV31Q` on `pts/2`,
started 2026-11-12 05:19 MSK.

| time (MSK) | VmRSS | RssAnon | note |
|---|---|---|---|
| 11:46:15 | 4 749 576 kB | 4 655 432 kB | first sample |
| 11:48:16 | 5 050 844 kB | 4 956 700 kB | |
| 11:49:01 | 5 248 080 kB | 5 153 936 kB | |
| 11:49:46 | 5 357 352 kB | 5 263 208 kB | +600 MB in 90 s ≈ 6.7 MB/s |
| 11:54 (final) | 5 646 768 kB | 5 552 624 kB | VmHWM 5 746 844 kB |

Scope `run-p525145-i8923567.scope`: `memory.high = 6 648 602 624` B (6341 MiB),
`memory.events high = 5823`, `oom_kill = 0`. The gap to the kill threshold was
about 1 GB, i.e. roughly two more minutes at the measured rate.

`smaps_rollup` at 11:46: `Pss_Anon 4 655 432 kB`, `Pss_File 43 472 kB`,
`Swap 0` — 98 % anonymous. The largest regions in `/proc/658930/smaps` are
unnamed `rw-p` mappings of 907 / 534 / 524 / 479 / 370 MB, while
`[anon:JSGigacage]` is only 89 MB. The growth is therefore **not** the JS object
heap and **not** file/tree-sitter caches: it is large anonymous allocations
(the arena and its large-object buffers).

Also ruled out: session data. `part` rows for the `pts/2` sessions total
single-digit megabytes and the largest single `part` in the whole database is
4 MB; the 3.4 GB SQLite file is historical, not resident.

## Reproduction (isolated, no live process touched)

Stand 1 — parse a 690 KB roadmap and fold features (synthetic view):

| mode | start | after 300 iterations | behaviour |
|---|---|---|---|
| no explicit GC | 41 MB | 122 MB | linear, +0.27 MB/iteration |
| `Bun.gc(true)` every 10 | 41 MB | 74 MB (flat from i=50) | stable |

Stand 2 — the real code path (`readRoadmapMerged` + `buildChecklist` from
`packages/opencode/src`), PM4 repository (675 KB active + 858 KB finished,
69 + 225 features, 67 versions), 120 iterations:

| mode | start | end | peak |
|---|---|---|---|
| no explicit GC | 104 MB | 198 MB | 198 MB |
| `Bun.gc(true)` every 10 | 105 MB | 138 MB | 146 MB |

Both stands reproduce the same shape: ~0.8 MB of garbage per read, flat when the
collector is forced. The live process compounds it: 6.7 MB/s is about eight
reads per second, not the two the timers alone suggest.

## Mechanism in the code

- `packages/opencode/src/nocowboy/plugins/roadmap-live.ts:42` —
  `createRoadmapRevision` starts a `setInterval` (default `REFRESH_MS = 2000`)
  that increments `revision` unconditionally; watchers add more refreshes.
- Two instances exist, each with its own timer:
  - `plugins/sidebar-roadmap.tsx:227` — default 2000 ms, gated by `visible`;
  - `cli/cmd/tui/routes/session/sidebar.tsx:883` — 10 000 ms, **not** gated by
    `visible`, plus a `createMemo` that calls `readRoadmapChecklist` on each
    revision.
- `roadmap/archive.ts:181` `readRoadmapPair` / `:195` `readRoadmapMerged` have
  **no cache**: every call reads both files with `readFileSync` and parses them.
- `docs/roadmap.json` did not change for seven hours (mtime 04:17:07, size
  constant across four 3-second samples), yet the log shows the file read twice
  every ~3 seconds — roughly 30 000 identical parses over a 6.5-hour session.

## Hypothesis, and how it was tested

> The TUI's anonymous memory grows because the roadmap surfaces re-read and
> re-parse unchanged roadmap files on a timer, and the collector does not return
> the resulting arena to the kernel, until `memory.high` is reached and the
> watcher restarts the process.

Tested by (a) sampling the live process's `smaps_rollup` and scope events,
(b) confirming the files were unchanged while being re-read, and (c) running the
same read+parse+build loop in isolation with and without a forced GC. The
isolated loop grows linearly and flattens under GC; the live process shows the
same anonymous-only growth and the same 5823 high-throttle events.

## Proposed fix (not applied in this pass)

1. **Cache the read by file identity** in `roadmap/archive.ts`
   (`readRoadmapPair`): keep the last parsed result per path keyed by
   `(mtimeMs, size)` and re-parse only when either changes. A `revision`
   increment then costs a `stat`, not a 1.5 MB parse. Expected effect: the
   reproduced ≥1.2 MB/s of garbage drops to ~0 while the files are unchanged;
   in an idle session the growth rate returns to the baseline (see the flat
   GC row), so the 99 % threshold is never approached without real work.
2. **Gate the shell timer** (`sidebar.tsx:883`) with `visible`, like
   `sidebar-roadmap.tsx` does — a hidden tab should not re-read at all.
3. **Deduplicate the timers**: one `createRoadmapRevision` per project root,
   shared by the surfaces, instead of one timer per component.
4. Follow-up, not part of this fix: the watcher compares `anon` (whole arena)
   with the share. Once garbage stops being produced at idle, the remaining
   spikes come from real work; whether the threshold should use the heap size
   instead is an ADR-014 question, not a bug fix.

Expected effect in numbers: 30 000 parses × ~0.8 MB ≈ 24 GB of garbage avoided
per 6.5-hour session; at the measured collection rate that is the difference
between reaching `memory.high` and staying near the idle baseline.

## How to reproduce

```bash
# live growth and the kill threshold
awk '/VmRSS|RssAnon|VmHWM/' /proc/<tui-pid>/status
cat /sys/fs/cgroup/.../run-<id>.scope/memory.high
cat /sys/fs/cgroup/.../run-<id>.scope/memory.events

# the read loop in isolation (real code path), from the repository root
bun /tmp/nocowboy/real-loop.ts nogc 120
bun /tmp/nocowboy/real-loop.ts gc 120
```

## Remaining uncertainty

An active turn (tool results, streams, subagent events) also allocates in the
same arena and was running during the measurement. The roadmap re-poll accounts
for at least 1.2 MB/s of the observed 6.7 MB/s by direct reproduction; the rest
needs a heap profile of a live turn after the read cache lands. The fix above is
the precondition for that measurement to mean anything.

## Fix applied (2026-11-12) and re-measurement

Three changes, all in the read path — no change to the watcher, the kill
threshold or the working tree:

1. `roadmap/archive.ts` — `readRoadmapPair` parses through `readCached`, keyed by
   `(mtimeMs, size)` of the active file and the finished archive
   (`roadmapReadStamp` exposes the same identity). An unchanged read costs one
   `stat`. A file replaced between the stat and the read is not cached.
   `resetRoadmapReadCache()` exists for tests.
2. `plugins/roadmap-checklist-source.ts` — `readRoadmapChecklist` caches the
   built view under the full input tuple (file stamp, goal overlay, hidden set,
   running set) with a bound of 16 entries. Keyed by the tuple, not by root,
   because the shell badge and the roadmap tab alternate with different inputs;
   a single entry per root would miss on every alternation.
3. `cli/cmd/tui/routes/session/sidebar.tsx` — the shell's 10 s poll is gated on
   the roadmap tab being visible. The watcher still refreshes on a real file
   change while hidden, and becoming visible refreshes immediately.

Not done, and why: one shared `createRoadmapRevision` per project. With the view
cache the second surface costs one `stat` plus a cache hit, so the shared-context
refactor buys nothing measurable and would touch every sidebar consumer.

Measured with `readRoadmapChecklist` against the PM4 repository (675 KB active +
858 KB finished, 290 merged features), 120–150 iterations, **no explicit GC**:

| stage | start | end | shape |
|---|---|---|---|
| before any cache | 104 MB | 198 MB | linear, +0.78 MB/iteration |
| parse cache only | 102 MB | 137 MB | linear, +0.29 MB/iteration |
| parse + view cache | 100 MB | 114 MB | flat from i≈30 (114–115 MB at i=150) |
| both surfaces alternating | 101 MB | 115 MB | flat (114–115 MB at i=120) |

The remaining step is one-time: the first read parses and builds, every later
tick returns the same objects. At the UI cadence (2 s for the tab, 10 s for the
shell, plus watcher refreshes) an idle session now allocates nothing per tick,
so the anonymous arena no longer walks toward 99 % of `memory.high` while no
work is happening.

Numbers are per process and independent of the live `pts/2` instance, which was
not touched and continues to run the pre-fix binary.
