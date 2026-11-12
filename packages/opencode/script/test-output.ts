// kilocode_change - new file
//
// Progress output for the isolated test runner.
//
// The runner is long: a full pass is ~860 files. When its stdout is a pipe (an
// agent tool, CI, `| tee`), Bun buffers it and the reader sees nothing until the
// process exits — so a two-minute-per-file run looks like a hang, and the reader
// has no evidence it is making progress. Two guarantees fix that:
//
//   1. every line reaches the terminal sink immediately, one write per line;
//   2. `--log <file>` mirrors the same lines to a file, so a buffered pipe still
//      leaves a readable trail on disk.
//
// Ordering is preserved across concurrent workers by chaining the writes: a
// parallel test run must not interleave half-lines.

export interface OutputSink {
  /** Emit one line to the terminal sink and, when configured, the log file. */
  line(text: string): void
  /** Resolve when every queued line has been written. */
  flush(): Promise<void>
}

export interface OutputOptions {
  /** Terminal destination. `Bun.write(Bun.stdout, ...)` in the runner. */
  terminal: (text: string) => Promise<unknown> | unknown
  /** Mirror destination, usually `appendFile`. Omitted when `--log` is absent. */
  append?: (text: string) => Promise<unknown> | unknown
}

/** A sink that writes each line once, in order, and can be flushed. */
export function createOutput(options: OutputOptions): OutputSink {
  let pending: Promise<unknown> = Promise.resolve()
  const enqueue = (write: () => Promise<unknown> | unknown) => {
    pending = pending.then(write).catch(() => {
      // A closed pipe (reader gone) must not turn into a test-run failure: the
      // file log, when configured, is the record that survives.
    })
  }
  return {
    line(text: string) {
      enqueue(() => options.terminal(text + "\n"))
      if (options.append) enqueue(() => options.append!(text + "\n"))
    },
    async flush() {
      await pending
    },
  }
}
