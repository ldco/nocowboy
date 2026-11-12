// kilocode_change - new file
//
// The isolated runner prints progress for a long run (~860 files, minutes).
// With stdout as a pipe, Bun buffers: the reader saw NOTHING until the process
// exited, so a working run looked hung and there was no way to tell progress
// from a stall. Every line must reach the terminal sink immediately, and
// `--log <file>` must leave the same lines on disk.

import { describe, expect, test } from "bun:test"
import { createOutput } from "../../script/test-output"

describe("createOutput — test runner progress", () => {
  test("writes each line to the terminal before the next one", async () => {
    const seen: string[] = []
    const out = createOutput({ terminal: (text) => void seen.push(`t:${text}`) })
    out.line("first")
    out.line("second")
    await out.flush()
    expect(seen).toEqual(["t:first\n", "t:second\n"])
  })

  test("mirrors every line into the log file in order", async () => {
    const seen: string[] = []
    const out = createOutput({
      terminal: (text) => void seen.push(`t:${text}`),
      append: (text) => void seen.push(`f:${text}`),
    })
    out.line("a")
    out.line("b")
    await out.flush()
    expect(seen).toEqual(["t:a\n", "f:a\n", "t:b\n", "f:b\n"])
  })

  test("keeps a defined order when writes resolve out of order", async () => {
    const seen: string[] = []
    const out = createOutput({
      terminal: async (text) => {
        await new Promise((resolve) => setTimeout(resolve, text.trim() === "slow" ? 20 : 0))
        seen.push(text.trim())
      },
    })
    out.line("slow")
    out.line("fast")
    await out.flush()
    expect(seen).toEqual(["slow", "fast"])
  })

  test("a closed pipe does not fail the run and the log still gets the line", async () => {
    const logged: string[] = []
    const out = createOutput({
      terminal: () => {
        throw new Error("EPIPE")
      },
      append: (text) => void logged.push(text),
    })
    out.line("survives")
    await out.flush()
    expect(logged).toEqual(["survives\n"])
  })

  test("flush resolves only after every queued line landed", async () => {
    const seen: string[] = []
    const out = createOutput({
      terminal: async (text) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        seen.push(text.trim())
      },
    })
    out.line("x")
    await out.flush()
    expect(seen).toEqual(["x"])
  })
})
