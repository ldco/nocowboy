import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { handleScheduleCommand, parseScheduleCommand, tokenize } from "../../../src/nocowboy/scheduler/command"
import { list } from "../../../src/nocowboy/scheduler"

const roots: string[] = []
async function root(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nocowboy-schedule-cmd-"))
  roots.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("/schedule parsing", () => {
  test("tokenizer keeps quoted strings together", () => {
    expect(tokenize('add --in 5m --command "echo hello world"')).toEqual([
      "add",
      "--in",
      "5m",
      "--command",
      "echo hello world",
    ])
  })

  test("list, remove and status", () => {
    expect(parseScheduleCommand("")).toEqual({ action: "list" })
    expect(parseScheduleCommand("list")).toEqual({ action: "list" })
    expect(parseScheduleCommand("remove sch_1")).toEqual({ action: "remove", id: "sch_1" })
    expect(parseScheduleCommand("status sch_1")).toEqual({ action: "status", id: "sch_1" })
  })

  test("add with a delay goal and a cron shell command", () => {
    expect(parseScheduleCommand("add --in 10m --goal fix the tests")).toEqual({
      action: "add",
      input: { commandKind: "goal", command: "fix the tests", inMs: 600_000 },
    })
    expect(parseScheduleCommand('add --cron "*/5 * * * *" --command "bun test"')).toEqual({
      action: "add",
      input: { commandKind: "shell", command: "bun test", cron: "*/5 * * * *" },
    })
  })

  test("bad input returns a usage error instead of a silent no-op", async () => {
    const bad = [
      "add --in 5m",
      "add --goal x",
      "add --in 5 --goal x",
      "add --in 5m --cron \"*/5 * * * *\" --goal x",
      "frobnicate",
      'add --in 5m --command "unterminated',
    ]
    for (const input of bad) expect(parseScheduleCommand(input).action).toBe("usage")

    const invalidCron = await handleScheduleCommand("add --cron nope --goal x", { root: await root() })
    expect(invalidCron.output).toContain("Schedule error:")
  })
})

describe("/schedule handler", () => {
  test("adds, lists and cancels through one data dir", async () => {
    const dir = await root()
    const now = Date.parse("2026-01-01T00:00:00.000Z")
    const added = await handleScheduleCommand("add --in 10m --goal ship it", { root: dir, now: () => now })
    expect(added.output).toContain("next run 2026-01-01T00:10:00.000Z")

    const tasks = await list({ root: dir })
    expect(tasks.length).toBe(1)
    const listed = await handleScheduleCommand("list", { root: dir, now: () => now })
    expect(listed.output).toContain(tasks[0]!.id)
    expect(listed.output).toContain("goal: ship it")

    const removed = await handleScheduleCommand(`remove ${tasks[0]!.id}`, { root: dir, now: () => now })
    expect(removed.output).toContain("never fire again")
  })

  test("unknown ids and malformed schedules produce honest text", async () => {
    const dir = await root()
    const missing = await handleScheduleCommand("remove sch_missing", { root: dir })
    expect(missing.output).toContain("Schedule error: no schedule")
    const usage = await handleScheduleCommand("add --in 5m", { root: dir })
    expect(usage.output).toContain("--goal <text> or --command")
  })
})
