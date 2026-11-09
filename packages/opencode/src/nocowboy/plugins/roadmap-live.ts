// Live revision counter for the roadmap files and the task worktrees.
//
// `docs/roadmap.json` (+ the finished archive) is the source of truth, but it is
// a file, not an event stream: a merge, a human edit, or a concurrent process
// can rewrite it without telling the TUI. The same is true for the parallel
// workers: a worker is "running" as soon as its `.nocowboy/worktrees/<id>`
// directory exists, which is not written to the roadmap until the merge.
//
// Every surface that renders roadmap state (the tab, the tab-bar badge)
// therefore shares this one counter: `fs.watch` on `docs/` and on the worktree
// directory makes a change land immediately, and the poll is the fallback for
// filesystems where watch is missing or drops an event.

import { existsSync, watch, type FSWatcher } from "node:fs"
import path from "node:path"
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import { mark as fdMark } from "@/nocowboy/diagnostics/fd-probe"

/** File-read fallback cadence when no watch event arrives. */
const REFRESH_MS = 2_000

/** Coalesce one atomic save (write + rename) into one re-read. */
const WATCH_DEBOUNCE_MS = 50

/** Task worktrees, relative to the repository root (mirrors `WORKTREE_DIR`). */
const WORKTREE_PATH = path.join(".nocowboy", "worktrees")

export interface RoadmapRevision {
  /** Monotonic counter: read it inside a memo to re-run the file read. */
  revision: Accessor<number>
  /** Force a re-read now, e.g. after a write that must be reflected even on failure. */
  refresh: () => void
}

/**
 * Live revision of the roadmap inputs.
 *
 * `visible` pauses a surface that is hidden: a background tab should not pay for
 * a file read it cannot show. Watchers stay attached so the first visible frame
 * is already correct.
 */
export function createRoadmapRevision(input: {
  root: () => string
  visible?: () => boolean
  /** Poll cadence. Large values are fine where the surface is always mounted. */
  pollMs?: number
}): RoadmapRevision {
  const [revision, setRevision] = createSignal(0)
  const refresh = () => {
    fdMark("sidebar:roadmap-refresh")
    setRevision((value) => value + 1)
  }

  const watchers = new Map<string, FSWatcher>()
  let watchedRoot: string | undefined
  let pending: ReturnType<typeof setTimeout> | undefined

  /** Coalesce a burst of fs events into one re-read. */
  function schedule() {
    if (pending) clearTimeout(pending)
    pending = setTimeout(() => {
      pending = undefined
      // A watcher cannot be attached before its directory exists. Retry here so
      // the first worker to create `.nocowboy/worktrees` is picked up by watch
      // on the next event instead of waiting for the poll.
      ensureWatchers(input.root())
      refresh()
    }, WATCH_DEBOUNCE_MS)
  }

  function watchDir(directory: string, accept?: (file: string) => boolean) {
    if (watchers.has(directory)) return
    if (!existsSync(directory)) return
    try {
      const watcher = watch(directory, { persistent: false }, (_event, file) => {
        if (file && accept && !accept(String(file))) return
        schedule()
      })
      watcher.on("error", () => {
        watcher.close()
        watchers.delete(directory)
      })
      watchers.set(directory, watcher)
    } catch {
      // Missing directory or an OS without watch support: polling covers it.
    }
  }

  function ensureWatchers(root: string) {
    if (!root) return
    if (root !== watchedRoot) {
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
      watchedRoot = root
    }
    // Only roadmap writes matter here; feature docs and attestations land in
    // the same directory and must not trigger a roadmap re-read.
    watchDir(path.join(root, "docs"), (file) => file.includes("roadmap"))
    // Creating `.nocowboy/worktrees` itself is reported by its parent; events
    // for individual task directories come from the worktree watcher below.
    // A project that has never run the harness has no `.nocowboy` yet, so the
    // repository root is the parent that sees its first creation.
    if (!existsSync(path.join(root, ".nocowboy"))) {
      watchDir(root, (file) => file === ".nocowboy")
    }
    watchDir(path.join(root, ".nocowboy"), (file) => file === "worktrees")
    watchDir(path.join(root, WORKTREE_PATH))
  }

  // Attach watchers for the current root and detach them when it changes.
  createEffect(() => {
    ensureWatchers(input.root())
    onCleanup(() => {
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
      watchedRoot = undefined
    })
  })

  // Refresh on mount and whenever a hidden surface becomes visible again.
  createEffect(() => {
    void input.root()
    if (input.visible?.() === false) return
    refresh()
  })

  const timer = setInterval(() => {
    if (input.visible?.() === false) return
    ensureWatchers(input.root())
    refresh()
  }, input.pollMs ?? REFRESH_MS)
  onCleanup(() => {
    clearInterval(timer)
    if (pending) clearTimeout(pending)
    pending = undefined
  })

  return { revision, refresh }
}
