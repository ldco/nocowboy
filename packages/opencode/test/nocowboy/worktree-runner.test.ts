import { describe, expect, it } from "bun:test"
import os from "node:os"
import { runCommand } from "@/nocowboy/roadmap/worktree-runner"

const cwd = os.tmpdir()

describe("worktree command runner", () => {
  it("streams output while the process is still running", async () => {
    let resolved = false
    let streamedBeforeExit = false
    const promise = runCommand({
      cwd,
      argv: ["bash", "-c", "echo first; sleep 0.4; echo second"],
      stepKey: "test",
      step: "Стриминг",
      timeoutMs: 5_000,
      stallMs: 5_000,
      onProgress: (event) => {
        if (event.phase === "output" && event.line.includes("first") && !resolved) streamedBeforeExit = true
      },
    }).then((result) => {
      resolved = true
      return result
    })

    const result = await promise
    expect(result.ok).toBe(true)
    expect(result.stdout).toContain("first")
    expect(result.stdout).toContain("second")
    expect(streamedBeforeExit).toBe(true)
  })

  it("kills a hung command at the timeout and reports it", async () => {
    const started = Date.now()
    const result = await runCommand({
      cwd,
      argv: ["bash", "-c", "sleep 30"],
      stepKey: "test",
      step: "Зависшая команда",
      timeoutMs: 300,
      stallMs: 10_000,
    })
    expect(result.ok).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(result.kind).toBe("timeout")
    expect(result.error).toContain("время ожидания")
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it("kills the whole process group when cancelled", async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 150)
    const started = Date.now()
    const result = await runCommand({
      cwd,
      argv: ["bash", "-c", "sleep 30"],
      stepKey: "test",
      step: "Отмена",
      timeoutMs: 10_000,
      stallMs: 10_000,
      signal: controller.signal,
    })
    clearTimeout(timer)
    expect(result.ok).toBe(false)
    expect(result.cancelled).toBe(true)
    expect(result.kind).toBe("cancelled")
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it("warns when a running command produces no output", async () => {
    const controller = new AbortController()
    const events: string[] = []
    const timer = setTimeout(() => controller.abort(), 1_500)
    const result = await runCommand({
      cwd,
      argv: ["bash", "-c", "sleep 30"],
      stepKey: "test",
      step: "Тишина",
      timeoutMs: 10_000,
      stallMs: 1_000,
      signal: controller.signal,
      onProgress: (event) => events.push(event.phase),
    })
    clearTimeout(timer)
    expect(events).toContain("stall")
    expect(result.cancelled).toBe(true)
  })
})
