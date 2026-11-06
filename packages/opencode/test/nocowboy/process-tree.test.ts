import { describe, expect, it } from "bun:test"
import { spawn } from "node:child_process"
import { killProcessTree, processAlive, processDescendants } from "@/nocowboy/process-tree"

const posix = process.platform !== "win32"

describe("process tree kill", () => {
  it.skipIf(!posix)(
    "kills a descendant that left the process group with setsid",
    async () => {
      // The direct child is the group leader; the grandchild calls setsid and
      // gets its own session, which is exactly what escaped a group-only kill.
      const child = spawn("sh", ["-c", "setsid sleep 60 & sleep 60"], {
        detached: true,
        stdio: "ignore",
      })
      const pid = child.pid
      expect(pid).toBeTruthy()
      if (!pid) return
      try {
        await Bun.sleep(200)
        const descendants = processDescendants(pid)
        expect(descendants.length).toBeGreaterThan(0)

        await killProcessTree(pid, { graceMs: 250 })
        await Bun.sleep(200)

        expect(processAlive(pid)).toBe(false)
        for (const descendant of descendants) expect(processAlive(descendant)).toBe(false)
      } finally {
        try {
          process.kill(pid, "SIGKILL")
        } catch {
          // already gone
        }
        child.unref()
      }
    },
    10_000,
  )
})
