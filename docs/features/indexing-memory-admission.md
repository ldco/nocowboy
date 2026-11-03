# Code indexing — independent memory admission and resumable scan

Indexing no longer borrows the process-wide `budget.max_rss_mb` ceiling. That
ceiling defaults to 1/16 of RAM (clamped to 2048 MiB), so a busy TUI could
already exceed it before indexing started and indexing was permanently refused:

```
Memory budget exceeded (2194 of 1981 MiB used (111%)):
refusing to start code indexing.
```

## Admission budget

`indexing` now has its own optional keys:

| Key | Default | Meaning |
| --- | --- | --- |
| `maxRssMb` | half of physical RAM, clamped 1024–8192 | process RSS ceiling used to admit indexing |
| `minHeadroomMb` | 256 | free headroom required below that ceiling |

Admission evaluates process RSS against the indexing ceiling, checks free system
memory (`MemAvailable` on Linux, `os.freemem` elsewhere), and refuses with a
diagnostic containing:

- current RSS and ceiling;
- remaining headroom and required headroom;
- total/free system memory;
- whether idle caches were released before the check;
- the next action, and the fact that existing index data is preserved.

Idle-cache relief (indexing worker trim + GC) runs at most once per 30-second
cooldown when an admission check fails.

## Bounded scan and resume

- Parsing and embedding already use bounded concurrency and batches; the
  50,000-file cap is now enforced with a warning.
- A file hash is checkpointed only after every batch that contains that file
  succeeded. A later failed batch no longer marks a partially indexed file as
  current.
- Completed files are checkpointed independently when another file fails, so a
  retry does not re-embed work that already landed.
- A truncated scan skips the deleted-file sweep: files outside the cap were not
  examined and must not be treated as deleted.

## Verification

- `packages/opencode/test/nocowboy/memory-budget.test.ts`
- `packages/opencode/test/nocowboy/memory-gate.test.ts`
- `packages/nocowboy-indexing/test/nocowboy/indexing/processors/scanner.test.ts`
