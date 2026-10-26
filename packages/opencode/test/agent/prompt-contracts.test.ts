// Contract tests for the agent prompts that drive an unattended roadmap run.
//
// These are not style checks. Each assertion pins a rule that a real 11.9 h run
// paid for: a conductor that split items into "stage 1 of 2" (twice the workers,
// each re-reading the project), reviewers that re-audited from scratch, and a
// `sleep 120` that waited for a background server instead of reading its logs.

import { describe, expect, it } from "bun:test"

import WORKER from "../../src/agent/prompt/worker.txt"
import WORKER_RU from "../../src/agent/prompt/worker.ru.txt"
import REVIEWER from "../../src/agent/prompt/reviewer.txt"
import REVIEWER_RU from "../../src/agent/prompt/reviewer.ru.txt"

const flat = (text: string) => text.replace(/\s+/g, " ")

describe("worker prompt contract", () => {
  it("forbids delivering half a roadmap item", () => {
    expect(flat(WORKER)).toContain("Finish the WHOLE item in this session")
    expect(flat(WORKER)).toContain("Do not split a roadmap item into stages")
    expect(flat(WORKER)).toContain("a half-done item is not")
    // The old wording invited a partial handoff ("when your part is complete").
    expect(flat(WORKER)).not.toContain("When your part is complete")
  })

  it("tells the worker to batch independent tool calls", () => {
    expect(flat(WORKER)).toContain("Independent reads, greps and globs belong in ONE assistant message")
    expect(flat(WORKER_RU)).toContain("Независимые read, grep и glob — в ОДНОМ сообщении")
  })

  it("carries the same rules in the Russian prompt", () => {
    expect(flat(WORKER_RU)).toContain("Доведи WHOLE item за эту сессию")
    expect(flat(WORKER_RU)).not.toContain("Когда твоя часть готова")
  })
})

describe("reviewer prompt contract", () => {
  it("forbids sleeping to wait for a background process", () => {
    expect(flat(REVIEWER)).toContain("never `sleep` to wait")
    expect(flat(REVIEWER_RU)).toContain("никогда не `sleep`")
  })

  it("scopes a re-review to the findings and the diff", () => {
    expect(flat(REVIEWER)).toContain("Do not re-audit the whole item")
    expect(flat(REVIEWER_RU)).toContain("Не проводи полный аудит item'а заново")
  })
})
