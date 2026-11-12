import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { createEffect, createRoot } from "solid-js"
import { createRoadmapRevision } from "@/nocowboy/plugins/roadmap-live"

const roots: string[] = []

function tmpRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-roadmap-live-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs"), { recursive: true })
  return root
}

async function waitFor(condition: () => boolean, timeoutMs = 1_500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return true
    await Bun.sleep(10)
  }
  return false
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("roadmap live revision", () => {
  test("a hidden surface skips the fallback poll and catches up when shown", async () => {
    const root = tmpRoot()

    let visible = false
    let ticks = 0
    const dispose = createRoot((stop) => {
      const live = createRoadmapRevision({ root: () => root, visible: () => visible, pollMs: 40 })
      createEffect(() => {
        void live.revision()
        ticks += 1
      })
      return stop
    })

    try {
      // Mount refresh happens regardless; the poll is what the gate covers.
      const mounted = ticks
      await Bun.sleep(250)
      expect(ticks).toBe(mounted)

      // Becoming visible refreshes immediately: the shell's badge cannot be
      // stale when its tab is opened.
      visible = true
      expect(await waitFor(() => ticks > mounted, 1_000)).toBe(true)
    } finally {
      dispose()
    }
  })

  test("a new task worktree refreshes before the fallback poll", async () => {
    const root = tmpRoot()
    mkdirSync(path.join(root, ".nocowboy", "worktrees"), { recursive: true })

    let ticks = 0
    const dispose = createRoot((stop) => {
      const live = createRoadmapRevision({ root: () => root, pollMs: 60_000 })
      createEffect(() => {
        void live.revision()
        ticks += 1
      })
      return stop
    })

    try {
      // Mount refresh: the counter is wired before any worker exists.
      expect(ticks).toBeGreaterThan(0)
      const before = ticks

      // A worker picks up an item: `git worktree add` creates this directory.
      mkdirSync(path.join(root, ".nocowboy", "worktrees", "b-52"), { recursive: true })
      writeFileSync(path.join(root, ".nocowboy", "worktrees", "b-52", ".git"), "gitdir: /tmp/repo/.git/worktrees/b-52\n")

      // The 60s poll cannot be what fires: only the worktree watcher can.
      expect(await waitFor(() => ticks > before)).toBe(true)
    } finally {
      dispose()
    }
  })

  test("creating the worktree directory itself is picked up", async () => {
    const root = tmpRoot()

    let ticks = 0
    const dispose = createRoot((stop) => {
      const live = createRoadmapRevision({ root: () => root, pollMs: 60_000 })
      createEffect(() => {
        void live.revision()
        ticks += 1
      })
      return stop
    })

    try {
      expect(ticks).toBeGreaterThan(0)
      const before = ticks

      // A project that has never run the harness has no `.nocowboy`. The first
      // worktree creation builds the whole chain in one call; the root watcher
      // must see it and upgrade to the worktree watcher.
      mkdirSync(path.join(root, ".nocowboy", "worktrees", "b-53"), { recursive: true })

      expect(await waitFor(() => ticks > before)).toBe(true)
    } finally {
      dispose()
    }
  })
})
