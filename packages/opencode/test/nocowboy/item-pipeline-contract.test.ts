import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const here = import.meta.dir
const conductor = readFileSync(
  path.join(here, "..", "..", "src", "nocowboy", "autopilot", "autopilot.txt"),
  "utf8",
)
const autoEN = readFileSync(path.join(here, "..", "..", "src", "agent", "prompt", "auto.txt"), "utf8")
const autoRU = readFileSync(path.join(here, "..", "..", "src", "agent", "prompt", "auto.ru.txt"), "utf8")

const flat = (text: string) => text.replace(/\s+/g, " ")

describe("conductor contract: the per-item pipeline replaces the batch review barrier", () => {
  it("reviews each item as its worker finishes and never waits for the whole batch", () => {
    const text = flat(conductor)
    expect(text).toContain("Review each item as soon as its worker finishes")
    expect(text).toContain("never wait for the batch")
    // The removed barrier: the old wording was a dispatch instruction that read
    // like a joint review of the batch.
    expect(conductor).not.toContain("Review the whole batch in ONE message")
  })

  it("states that per-item review is not an integration review", () => {
    const text = flat(conductor)
    expect(text).toContain("Per-item review is not an integration review")
    expect(text).toContain("not a joint review")
    expect(text).toContain("Each reviewer only sees its own worktree")
  })

  it("names the real cross-item guarantees and the active batch-review gate", () => {
    const text = flat(conductor)
    expect(text).toContain("depends_on")
    expect(text).toContain("serialized rebase/merge")
    expect(text).toContain("merge queue (stack verification + bisection)")
    expect(text).toContain("merge gate")
    expect(text).toContain("level-A verify")
    expect(text).toContain("completion-audit")
    expect(text).toContain("batch-review")
    expect(text).toContain("combined diff")
    // The semantic gate is implemented: it is no longer deferred to a release.
    expect(text).not.toContain("1.27.0")
  })

  it("keeps the review budget and the exact-finding block", () => {
    const text = flat(conductor)
    expect(text).toContain("Two review cycles per item is the budget")
    expect(text).toContain("second REJECTED verdict moves the item to `blocked` with the exact finding")
  })

  it("forbids polling statuses: the conductor acts on compact events", () => {
    const text = flat(conductor)
    expect(text).toContain("Do not poll worktree or roadmap status")
    expect(text).toContain("intervenes only on an exception")
    expect(text).toContain("harness owns each item's pipeline")
  })
})

describe("dispatcher contract: EN prompt", () => {
  it("carries the same per-item pipeline invariants", () => {
    const text = flat(autoEN)
    expect(text).toContain("Item pipeline (roadmap runs)")
    expect(text).toContain("Per-item review is not an integration review")
    expect(text).toContain('not a "joint review"')
    expect(text).toContain("depends_on")
    expect(text).toContain("merge queue")
    expect(text).toContain("merge gate")
    expect(text).toContain("level-A verify")
    expect(text).toContain("completion-audit")
    expect(text).toContain("batch-review")
    expect(text).toContain("combined diff")
    expect(text).not.toContain("1.27.0")
    expect(text).toContain("two cycles")
    expect(text).toContain("Never more than W items in flight")
  })
})

describe("dispatcher contract: RU prompt", () => {
  it("carries the same per-item pipeline invariants", () => {
    const text = flat(autoRU)
    expect(text).toContain("Конвейер item")
    expect(text).toContain("не интеграционное ревью")
    expect(text).toContain("«joint review»")
    expect(text).toContain("depends_on")
    expect(text).toContain("merge queue")
    expect(text).toContain("merge gate")
    expect(text).toContain("level-A")
    expect(text).toContain("completion-audit")
    expect(text).toContain("batch-review")
    expect(text).toContain("объединённый дифф")
    expect(text).not.toContain("1.27.0")
    expect(text).toContain("двух циклов")
    expect(text).toContain("не больше W item'ов")
  })

  it("does not reintroduce the whole-batch review barrier", () => {
    expect(autoRU).not.toContain("Review the whole batch")
    expect(flat(autoRU)).toContain("Ревью по item'у — не интеграционное ревью")
  })
})
