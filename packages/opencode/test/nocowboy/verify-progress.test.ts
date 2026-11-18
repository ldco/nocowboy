import { describe, expect, it } from "bun:test"
import { verifyCommand, verifyProgressLine } from "@/nocowboy/roadmap/verify-progress"
import type { WorktreeProgress } from "@/nocowboy/roadmap/worktree-runner"

const event = (over: Partial<WorktreeProgress>): WorktreeProgress => ({
  phase: "start",
  code: "worktree.step",
  line: "",
  ...over,
})

describe("verify progress line", () => {
  it("names the command and the elapsed time while it runs", () => {
    const line = verifyProgressLine(event({ step: "Проверка: bun run test:unit", phase: "start" }), 12_000)
    expect(line).toBe("Проверка идёт 12 с: bun run test:unit")
  })

  it("prefers the explicit command over the step label", () => {
    expect(verifyCommand(event({ command: "pnpm run test:unit", step: "Проверка: other" }))).toBe("pnpm run test:unit")
  })

  it("formats minutes and uses one line per state, never a new row", () => {
    const running = verifyProgressLine(event({ command: "make test" }), 252_000)
    const done = verifyProgressLine(event({ command: "make test", phase: "done" }), 252_000)
    expect(running).toBe("Проверка идёт 4:12: make test")
    expect(done).toBe("Проверка завершена (4:12): make test")
    expect(running).not.toContain("\n")
    expect(done).not.toContain("\n")
  })

  it("a timeout is a visible message, not silence", () => {
    const line = verifyProgressLine(event({ command: "pnpm test", phase: "timeout", timeoutMs: 1_800_000 }), 1_800_000)
    expect(line).toBe("Проверка превысила таймаут (30:00): pnpm test. Worktree и ветка сохранены.")
  })

  it("ignores non-verifier steps", () => {
    expect(verifyProgressLine(event({ step: "Rebase onto trunk", phase: "start" }), 1_000)).toBeUndefined()
  })
})
