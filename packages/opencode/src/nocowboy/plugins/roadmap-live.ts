// Live revision counter for the roadmap files.
//
// `docs/roadmap.json` (+ the finished archive) is the source of truth, but it is
// a file, not an event stream: a merge, a human edit, or a concurrent process
// can rewrite it without telling the TUI. Every surface that renders roadmap
// state (the tab, the tab-bar badge) therefore shares this one counter: an
// `fs.watch` makes a write land immediately and the poll is the fallback for
// filesystems where watch is missing or drops an event.

import { watch } from "node:fs"
import path from "node:path"
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"

/** File-read fallback cadence when no watch event arrives. */
const REFRESH_MS = 2_000

/** Coalesce one atomic save (write + rename) into one re-read. */
const WATCH_DEBOUNCE_MS = 50

export interface RoadmapRevision {
  /** Monotonic counter: read it inside a memo to re-run the file read. */
  revision: Accessor<number>
  /** Force a re-read now, e.g. after a write that must be reflected even on failure. */
  refresh: () => void
}

/**
 * Live revision of the roadmap files.
 *
 * `visible` pauses a surface that is hidden: a background tab should not pay for
 * a file read it cannot show. Without it the counter keeps both watch and poll
 * alive for as long as the calling component is mounted.
 */
export function createRoadmapRevision(input: {
  root: () => string
  visible?: () => boolean
  /** Poll cadence. Large values are fine where the surface is always mounted. */
  pollMs?: number
}): RoadmapRevision {
  const [revision, setRevision] = createSignal(0)
  const refresh = () => setRevision((value) => value + 1)

  // Refresh on mount and whenever a hidden surface becomes visible again.
  createEffect(() => {
    if (input.visible?.() === false) return
    refresh()
  })

  const timer = setInterval(() => {
    if (input.visible?.() === false) return
    refresh()
  }, input.pollMs ?? REFRESH_MS)
  onCleanup(() => clearInterval(timer))

  createEffect(() => {
    const docs = path.join(input.root(), "docs")
    let watcher: ReturnType<typeof watch> | undefined
    let pending: ReturnType<typeof setTimeout> | undefined
    try {
      watcher = watch(docs, { persistent: false }, (_event, file) => {
        if (file && !String(file).includes("roadmap")) return
        if (pending) clearTimeout(pending)
        pending = setTimeout(() => {
          pending = undefined
          refresh()
        }, WATCH_DEBOUNCE_MS)
      })
      watcher.on("error", () => {
        watcher?.close()
        watcher = undefined
      })
    } catch {
      // Missing docs/ directory or an OS without watch support: polling covers it.
    }
    onCleanup(() => {
      if (pending) clearTimeout(pending)
      watcher?.close()
    })
  })

  return { revision, refresh }
}
