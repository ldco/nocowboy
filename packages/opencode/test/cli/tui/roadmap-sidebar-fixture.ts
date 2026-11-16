import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { directory } from "../cmd/tui/sync-fixture"
import type { HeadlessHarness } from "./headless-harness"

const ROADMAP = path.join(directory, "docs", "roadmap.json")
export const WORKTREES = path.join(directory, ".nocowboy", "worktrees")

/** Poll a live frame until `needle` disappears; returns the first clean frame. */
export async function waitGone(harness: HeadlessHarness, needle: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    last = harness.renderer.captureCharFrame()
    if (!last.includes(needle)) return last
    await Bun.sleep(10)
  }
  throw new Error(`"${needle}" still rendered after ${timeoutMs}ms; last frame:\n${last}`)
}

export function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

/** Foreground colour of the cell that renders `glyph`, as "r,g,b,a". */
function spanFg(harness: HeadlessHarness, glyph: string): string {
  for (const line of harness.renderer.captureSpans().lines) {
    for (const span of line.spans) {
      if (span.text.trim() === glyph) return span.fg.toInts().join(",")
    }
  }
  throw new Error(`span "${glyph}" not found in frame:\n${harness.renderer.captureCharFrame()}`)
}

export async function waitForFg(
  harness: HeadlessHarness,
  glyph: string,
  other: string,
  equal: boolean,
  timeoutMs = 3000,
) {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    try {
      const a = spanFg(harness, glyph)
      const b = spanFg(harness, other)
      last = `${glyph}=${a} ${other}=${b}`
      if ((a === b) === equal) return
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    await Bun.sleep(10)
  }
  throw new Error(`fg condition "${glyph} ${equal ? "==" : "!="} ${other}" not met: ${last}`)
}

export function writeRoadmap(features: unknown[]) {
  mkdirSync(path.dirname(ROADMAP), { recursive: true })
  writeFileSync(ROADMAP, JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }) + "\n")
}

/** The worktree root must exist for the live watcher to attach. */
export function ensureWorktreeRoot() {
  mkdirSync(WORKTREES, { recursive: true })
}

/**
 * A running task worktree: the directory plus the worker session recorded when
 * the agent was dispatched. The `.git` marker alone is not the signal — a
 * crashed `start` leaves exactly that, and the sidebar showed "in progress" for
 * a worktree nobody worked in (PM4, 2026-11-14). `readRunningWorktrees` requires
 * the session record, so the fixture writes both, like a real dispatch does.
 */
export function writeWorktree(id: string, agent = "worker") {
  mkdirSync(path.join(WORKTREES, id), { recursive: true })
  writeFileSync(path.join(WORKTREES, id, ".git"), `gitdir: /tmp/repo/.git/worktrees/${id}\n`)
  const sessions = path.join(WORKTREES, ".sessions")
  mkdirSync(sessions, { recursive: true })
  writeFileSync(path.join(sessions, `${id}.${agent}.id`), `ses_${id}\n`)
}

/** A worktree directory left behind by a crashed start: no session was recorded. */
export function writeCrashedWorktree(id: string) {
  mkdirSync(path.join(WORKTREES, id), { recursive: true })
  writeFileSync(path.join(WORKTREES, id, ".git"), `gitdir: /tmp/repo/.git/worktrees/${id}\n`)
}

export function removeWorktree(id: string) {
  rmSync(path.join(WORKTREES, id), { recursive: true, force: true })
}

/** Drop everything this fixture wrote, so the next test starts from nothing. */
export function clearRoadmapFixtures() {
  rmSync(path.join(directory, "docs"), { recursive: true, force: true })
  rmSync(path.join(directory, ".nocowboy"), { recursive: true, force: true })
}
