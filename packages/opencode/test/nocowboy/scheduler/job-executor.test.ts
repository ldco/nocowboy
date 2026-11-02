import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { BackgroundJob } from "@/background/job"
import { add, get, tickEffect } from "../../../src/nocowboy/scheduler"
import type { Runner } from "../../../src/nocowboy/scheduler"
import { backgroundJobExecutor } from "../../../src/nocowboy/scheduler/job-executor"
import { testEffect } from "../../lib/effect"

const it = testEffect(BackgroundJob.defaultLayer)
const BASE = Date.parse("2026-01-01T00:00:00.000Z")

describe("scheduler through BackgroundJob", () => {
  it.instance("runs a due task as a background job and preserves its exit code", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const dir = yield* Effect.promise(() => mkdtemp(path.join(tmpdir(), "nocowboy-schedule-job-")))
      const runner: Runner = async () => ({ exitCode: 3, error: "boom", output: "partial" })
      const task = yield* Effect.promise(() =>
        add({ inMs: 1_000, commandKind: "shell", command: "ignored" }, { root: dir, now: () => BASE }),
      )
      const result = yield* tickEffect({
        root: dir,
        now: () => BASE + 1_000,
        runner,
        executor: backgroundJobExecutor(jobs),
      })

      expect(result.fired).toEqual([{ taskID: task.id, runID: expect.any(String), status: "error", exitCode: 3 }])
      const stored = yield* Effect.promise(() => get(task.id, { root: dir }))
      expect(stored?.lastExitCode).toBe(3)
      expect(stored?.lastStatus).toBe("error")
      // The run is visible in the shared background-job list.
      expect((yield* jobs.list()).map((job) => job.id)).toContain(`schedule:${task.id}`)
      yield* Effect.promise(() => rm(dir, { recursive: true, force: true }))
    }),
  )
})
