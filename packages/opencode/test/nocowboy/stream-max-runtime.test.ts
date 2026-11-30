import { describe, expect, test } from "bun:test"
import { withMaxRuntime, streamMaxRuntimeMessage } from "@/nocowboy/session/stream-idle"

// Helper: an async iterable that yields until told to stop, ticking shows
// "alive" events with no real content — the exact sparse-keepalive hang shape.
function tickingSource(events: number, delayMs = 5): AsyncIterable<number> {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < events; i++) {
        yield i
        await new Promise((r) => setTimeout(r, delayMs))
      }
    },
  }
}

describe("withMaxRuntime", () => {
  test("не трогает поток, который успевает закончиться", async () => {
    const out: number[] = []
    for await (const v of withMaxRuntime(tickingSource(3, 2), 60_000)) out.push(v)
    expect(out).toEqual([0, 1, 2])
  })

  test("срывает поток, который тикает дольше потолка даже с частыми событиями", async () => {
    const started = Date.now()
    const out: number[] = []
    let caught: unknown
    try {
      // 100 событий по 20мс = 2с, потолок 50мс — тикает, но не успевает.
      for await (const v of withMaxRuntime(tickingSource(100, 20), 50)) out.push(v)
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toContain("exceeded the maximum runtime")
    expect(out.length).toBeLessThan(100)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test("собственный return() освобождает таймер", async () => {
    const src = tickingSource(1_000_000, 5)
    const wrapped = withMaxRuntime(src, 60_000)
    const it = wrapped[Symbol.asyncIterator]()
    const first = await it.next()
    expect(first.done).toBe(false)
    if (it.return) await it.return()
    // После return() дальше не идём.
    const second = await it.next()
    expect(second.done).toBe(true)
  })

  test("maxRuntime <= 0 возвращает исходный поток без обёртки", () => {
    const src = tickingSource(1)
    expect(withMaxRuntime(src, 0)).toBe(src)
    expect(withMaxRuntime(src, -5)).toBe(src)
  })

  test("маркер ошибки несёт имя переменной env", () => {
    const msg = streamMaxRuntimeMessage(600_000)
    expect(msg).toContain("NOCOWBOY_STREAM_MAX_RUNTIME_MS")
  })
})
