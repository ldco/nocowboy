//
// nocowboy_change — total wall-clock cap for one LLM stream.
//
// ADR-013 (idle timeout) only bounds silence between events. A provider that
// emits sparse keep-alive events (an empty delta every few seconds) defeats
// it: the turn is technically "alive" while the parent session keeps waiting
// for content that never arrives (2026-11-30 run 043347: one task call, then
// 16 min of empty ticking). `maxRuntimeMs` bounds the WHOLE stream from the
// first `next()` to done, regardless of event frequency; <=0 disables.
//

export function streamMaxRuntimeMessage(maxMs: number) {
  return `LLM stream exceeded the maximum runtime of ${maxMs}ms and was cancelled. The provider kept emitting events, but the turn never completed (see NOCOWBOY_STREAM_MAX_RUNTIME_MS).`
}

/**
 * Wraps `source`: the whole iteration must finish within `maxRuntimeMs`
 * (wall clock from the first `next()`), even if events keep arriving.
 * `<=0` keeps the historical behaviour (no total bound).
 */
export function withMaxRuntime<T>(source: AsyncIterable<T>, maxRuntimeMs: number): AsyncIterable<T> {
  if (maxRuntimeMs <= 0) return source
  return {
    async *[Symbol.asyncIterator](): AsyncGenerator<T> {
      const iterator = source[Symbol.asyncIterator]()
      let timer: ReturnType<typeof setTimeout> | undefined
      let fired = false
      let rejectDeadline!: (reason?: unknown) => void
      const deadline = new Promise<never>((_, reject) => {
        rejectDeadline = reject
      })
      timer = setTimeout(() => {
        fired = true
        rejectDeadline(new Error(streamMaxRuntimeMessage(maxRuntimeMs)))
      }, maxRuntimeMs)
      try {
        while (true) {
          if (fired) throw new Error(streamMaxRuntimeMessage(maxRuntimeMs))
          const result = await Promise.race([iterator.next(), deadline])
          if (result.done) return result.value as T
          yield result.value
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        if (iterator.return) await iterator.return()
      }
    },
  }
}
