import { Effect } from "effect"
import type { ChildProcessHandle } from "effect/unstable/process/ChildProcessSpawner"
import { killProcessTree as killTreeRecursive } from "@/nocowboy/process-tree"

/**
 * Kill the shell child's whole process group, not just the direct child.
 *
 * `ChildProcessSpawner.kill` sends the signal only to the spawned shell; its
 * descendants (`bun run`, the test runner, per-file `bun test`) are orphaned
 * and reparented to init, so an abort looked like it did nothing while the
 * "frozen background process" ran to its own deadline. Because the command is
 * spawned `detached` it is a session leader (`pgid == pid`), so `kill(-pid)`
 * reaches every descendant at once.
 */
export function killProcessTree(handle: ChildProcessHandle): Effect.Effect<void> {
  return Effect.gen(function* () {
    const pid = Number(handle.pid)
    if (pid > 0 && process.platform !== "win32") {
      // /proc descendants + group, SIGTERM -> 750ms -> SIGKILL. A child that
      // setsid (a test server, a PTY) is in its own group; a plain group kill
      // left it running after an abort.
      yield* Effect.promise(() => killTreeRecursive(pid, { graceMs: 750 }))
      return
    }
    // Windows has no process group: only the direct-child kill path exists.
    yield* handle.kill({ forceKillAfter: "3 seconds" }).pipe(Effect.ignore)
  })
}
