import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_TURN_BOUNDARY_DEADLINE_MS, runTurnBoundary } from "@/nocowboy/session/turn-boundary"
import type { Goal } from "@/nocowboy/session/goal"
import type { DriveResult } from "@/nocowboy/roadmap/item-pipeline"

let boundarySeq = 0

const goal = (): Goal => ({ condition: "test", react: 0, maxTurns: 0, createdAt: 0, auto: true, roadmap: true, parallel: 1 })

function input(overrides: Partial<Parameters<typeof runTurnBoundary>[0]> = {}) {
  const root = mkdtempSync(join(tmpdir(), "turn-boundary-"))
  return {
    root,
    directory: root,
    sessionID: `ses_boundary_${++boundarySeq}`,
    config: {},
    goal: goal(),
    seams: {
      now: () => 1_000_000,
      reconcile: async () => emptyReconcile,
      summary: async () => ({ inReview: [] }),
      pending: () => [],
    },
    ...overrides,
  } satisfies Parameters<typeof runTurnBoundary>[0]
}

const emptyReconcile = { ok: true, unrecorded: [], repaired: [], reverted: [], proven: [], warnings: [] }

const emptyDrive: DriveResult = { ready: true, missing: [], states: [], events: [], started: [], blocked: [], text: "" }

describe("turn boundary", () => {
  it("does not hold the step on a slow drain and reports the work in the background", async () => {
    const state = input()
    let settled = false
    const started = performance.now()
    try {
      const result = await runTurnBoundary({
        ...state,
        deadlineMs: 50,
        seams: {
          ...state.seams,
          pending: () => ["item-a"],
          drain: async () => {
            await new Promise((resolve) => setTimeout(resolve, 300))
            settled = true
          },
          drive: async () => emptyDrive,
        },
      })
      const elapsed = performance.now() - started
      expect(elapsed).toBeLessThan(2_000)
      expect(result.background).toBe(true)
      expect(result.text.join("\n")).toContain("still running")
      expect(settled).toBe(false)
      // The drain was not cancelled: it finishes on its own, and the queue is durable.
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(settled).toBe(true)
    } finally {
      rmSync(state.root, { recursive: true, force: true })
    }
  })

  it("publishes the verifier command before the drain finishes", async () => {
    const state = input()
    const lines: string[] = []
    let release: (() => void) | undefined
    try {
      const result = await runTurnBoundary({
        ...state,
        deadlineMs: 50,
        onProgress: (line) => lines.push(line),
        seams: {
          ...state.seams,
          pending: () => ["item-a"],
          drain: async (args) => {
            args.onProgress?.({ phase: "start", code: "worktree.step", line: "", step: "Проверка: bun run test:unit" })
            await new Promise<void>((resolve) => {
              release = resolve
            })
          },
          drive: async () => emptyDrive,
        },
      })
      expect(lines[0]).toContain("Проверка идёт")
      expect(lines[0]).toContain("bun run test:unit")
      expect(result.text.join("\n")).toContain("still running")
    } finally {
      release?.()
      rmSync(state.root, { recursive: true, force: true })
    }
  })

  it("reports a drain failure as a warning instead of throwing", async () => {
    const state = input()
    try {
      const result = await runTurnBoundary({
        ...state,
        deadlineMs: 500,
        seams: {
          ...state.seams,
          pending: () => ["item-a"],
          drain: async () => {
            throw new Error("verifier exploded")
          },
          drive: async () => emptyDrive,
        },
      })
      expect(result.notes.some((note) => note.message === "merge drain failed" && note.data?.error === "verifier exploded")).toBe(true)
      expect(result.background).toBe(false)
    } finally {
      rmSync(state.root, { recursive: true, force: true })
    }
  })

  it("does not block on a slow reconcile", async () => {
    const state = input()
    try {
      const started = performance.now()
      const result = await runTurnBoundary({
        ...state,
        deadlineMs: 50,
        seams: {
          ...state.seams,
          reconcile: async () => {
            await new Promise((resolve) => setTimeout(resolve, 300))
            return emptyReconcile
          },
          drive: async () => emptyDrive,
        },
      })
      expect(performance.now() - started).toBeLessThan(1_000)
      expect(result.notes.some((note) => note.message.includes("reconcile continues in the background"))).toBe(true)
    } finally {
      rmSync(state.root, { recursive: true, force: true })
    }
  })

  it("appends the item pipeline text and warnings", async () => {
    const state = input()
    try {
      const result = await runTurnBoundary({
        ...state,
        deadlineMs: 500,
        seams: {
          ...state.seams,
          drive: async () => ({ ...emptyDrive, text: "item-a: reviewer started", blocked: ["item-b"], error: "driver warning" }),
        },
      })
      expect(result.text).toContain("item-a: reviewer started")
      expect(result.notes.some((note) => note.message === "item pipeline blocked items after the review budget")).toBe(true)
      expect(result.notes.some((note) => note.message === "item pipeline step failed")).toBe(true)
    } finally {
      rmSync(state.root, { recursive: true, force: true })
    }
  })

  it("stops the step on a stale build and never touches the roadmap", async () => {
    const state = input()
    try {
      const result = await runTurnBoundary({
        ...state,
        deadlineMs: 500,
        seams: {
          ...state.seams,
          stale: () => "harness build is stale",
          drive: async () => {
            throw new Error("must not run")
          },
        },
      })
      expect(result.stop).toBe("stale")
      expect(result.text[0]).toContain("harness build is stale")
    } finally {
      rmSync(state.root, { recursive: true, force: true })
    }
  })

  it("does nothing for a non-autopilot goal", async () => {
    const state = input()
    try {
      const result = await runTurnBoundary({ ...state, goal: { ...goal(), auto: false } })
      expect(result.text).toEqual([])
      expect(result.notes).toEqual([])
      expect(result.background).toBe(false)
    } finally {
      rmSync(state.root, { recursive: true, force: true })
    }
  })
})
