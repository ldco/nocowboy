/**
 * Cooperative background work.
 *
 * JavaScript has one thread per Worker. Any CPU loop that never awaits blocks
 * timers, sockets and the TUI on that thread. Background jobs are therefore
 * split into chunks and explicitly yield between them: the event loop gets a
 * turn, then the next chunk runs. Chunk size is a budget of work per turn, not
 * a time measurement, so a benchmark can assert a fixed number of yields.
 */

/** Resolve on the next macrotask, after pending I/O and timers had a turn. */
export function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof setImmediate === "function") {
      setImmediate(resolve)
      return
    }
    setTimeout(resolve, 0)
  })
}

export type ChunkOptions = {
  /** Items processed between yields. Default 16. */
  chunkSize?: number
  /** Test seam: replace the yield primitive. */
  yield?: () => Promise<void>
  /** Called after each completed chunk (progress observability). */
  onChunk?: (info: { done: number; total: number; chunks: number }) => void
  /** Stop early (cancellation). Checked before each chunk. */
  shouldStop?: () => boolean
}

export type ChunkResult = {
  processed: number
  chunks: number
  stopped: boolean
}

/**
 * Process `items` in chunks, yielding to the event loop between chunks.
 * The mapper itself must be synchronous: an async mapper would already yield,
 * which hides accidental CPU hogging instead of making it explicit.
 */
export async function runInChunks<T, R>(
  items: readonly T[],
  map: (item: T, index: number) => R,
  options: ChunkOptions = {},
): Promise<{ results: R[]; stats: ChunkResult }> {
  const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? 16))
  const yieldNow = options.yield ?? yieldToLoop
  const results: R[] = []
  let chunks = 0

  for (let start = 0; start < items.length; start += chunkSize) {
    if (options.shouldStop?.()) return { results, stats: { processed: results.length, chunks, stopped: true } }
    const end = Math.min(items.length, start + chunkSize)
    for (let index = start; index < end; index += 1) results.push(map(items[index]!, index))
    chunks += 1
    options.onChunk?.({ done: results.length, total: items.length, chunks })
    if (end < items.length) await yieldNow()
  }

  return { results, stats: { processed: results.length, chunks, stopped: false } }
}
