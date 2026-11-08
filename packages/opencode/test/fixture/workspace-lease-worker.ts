// Cross-process worker for the workspace-lease tests. It is a real second
// process: the lease must be enforced by the filesystem lock, not by shared
// memory, so the holder and the contender cannot be the same process.
import { Flock } from "@nocowboy/core/util/flock"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"

type Msg = {
  mode: "hold" | "try" | "peek"
  root: string
  sessionID: string
  runId?: string
}

function write(value: unknown) {
  process.stdout.write(JSON.stringify(value) + "\n")
}

async function main() {
  const msg = JSON.parse(process.argv[2] ?? "{}") as Msg
  const state = process.env.FLOCK_STATE
  if (state) Flock.setGlobal({ state })

  if (msg.mode === "peek") {
    write(WorkspaceLease.peek(msg.root))
    return
  }

  if (msg.mode === "try") {
    try {
      const lease = await WorkspaceLease.acquire({ root: msg.root, sessionID: msg.sessionID })
      write({ ok: true, owner: lease.owner })
      await lease.release()
    } catch (error) {
      const value = error as { code?: string; message?: string; owner?: unknown }
      write({ ok: false, code: value.code, message: value.message, owner: value.owner })
    }
    return
  }

  const lease = await WorkspaceLease.acquire({
    root: msg.root,
    sessionID: msg.sessionID,
    ...(msg.runId ? { runId: msg.runId } : {}),
  })
  write({ ok: true, owner: lease.owner })
  // Flock's heartbeat timer is unref'd on purpose; a ref'd interval keeps this
  // process alive as the owner until the parent signals it.
  const keep = setInterval(() => {}, 1_000)
  const stop = () => {
    clearInterval(keep)
    process.exit(0)
  }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
}

main().catch((error) => {
  write({ ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error) })
  process.exit(1)
})
