// Cross-process worker for the multi-runner tests. Every guarantee this file
// exercises is cross-process (claim races, trunk serialization, SIGKILL), so a
// shared-process test would not prove it.
import { appendFileSync } from "node:fs"
import { Flock } from "@nocowboy/core/util/flock"
import { markFeatureInReview } from "@/nocowboy/roadmap/archive"
import * as MultiRunner from "@/nocowboy/roadmap/multi-runner"
import * as RunnerQueue from "@/nocowboy/roadmap/runner-queue"
import { withTrunkLock } from "@/nocowboy/roadmap/trunk-lock"

type Message =
  | { mode: "claim-next"; root: string; runnerId: string; leaseMs: number }
  | { mode: "hold-next"; root: string; runnerId: string; leaseMs: number }
  | { mode: "hold"; root: string; runnerId: string; item: string; leaseMs: number }
  | { mode: "claim-item"; root: string; runnerId: string; item: string; leaseMs: number }
  | { mode: "enqueue"; root: string; ids: string[] }
  | { mode: "enqueue-merge"; root: string; ids: string[] }
  | { mode: "critical"; root: string; markerFile: string; label: string; holdMs: number }
  | { mode: "mark-in-review"; root: string; id: string }
  | { mode: "status"; root: string }

function write(value: unknown) {
  process.stdout.write(JSON.stringify(value) + "\n")
}

function settings(leaseMs: number): MultiRunner.MultiRunnerSettings {
  return { enabled: true, leaseMs, heartbeatMs: Math.max(100, Math.floor(leaseMs / 3)), orphanPolicy: "abort", maxRunners: 16 }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      clearTimeout(timer)
      resolve()
    }, ms)
  })
}

async function main() {
  const message = JSON.parse(process.argv[2] ?? "{}") as Message
  const state = process.env.FLOCK_STATE
  if (state) Flock.setGlobal({ state })

  if (message.mode === "claim-next") {
    const outcome = RunnerQueue.claimNext(message.root, { id: message.runnerId }, { leaseMs: message.leaseMs })
    write({ ok: true, claim: outcome.claim ?? null, recovered: outcome.recovered })
    return
  }

  if (message.mode === "hold-next") {
    const outcome = RunnerQueue.claimNext(message.root, { id: message.runnerId }, { leaseMs: message.leaseMs })
    write({ ok: true, claim: outcome.claim ?? null, recovered: outcome.recovered })
    // Keep the owner pid alive so its claim stays live while the parent checks
    // the race; SIGKILL of a dead process is the crash case, not this one.
    const keep = setInterval(() => {}, 1_000)
    const stop = () => {
      clearInterval(keep)
      process.exit(0)
    }
    process.on("SIGTERM", stop)
    process.on("SIGINT", stop)
    return
  }

  if (message.mode === "enqueue") {
    write({ ok: true, pending: RunnerQueue.enqueue(message.root, message.ids) })
    return
  }

  if (message.mode === "enqueue-merge") {
    write({ ok: true, pending: MultiRunner.enqueueMerges(message.root, message.ids) })
    return
  }

  if (message.mode === "status") {
    write({ ok: true, status: MultiRunner.status(message.root) })
    return
  }

  if (message.mode === "mark-in-review") {
    write(markFeatureInReview(message.root, message.id))
    return
  }

  if (message.mode === "critical") {
    const result = await withTrunkLock(message.root, async () => {
      appendFileSync(message.markerFile, `${message.label}-start\n`)
      await delay(message.holdMs)
      appendFileSync(message.markerFile, `${message.label}-end\n`)
      return "done"
    })
    write({ ok: true, result })
    return
  }

  if (message.mode === "claim-item") {
    const outcome = MultiRunner.claimItem({
      root: message.root,
      item: message.item,
      runnerId: message.runnerId,
      settings: settings(message.leaseMs),
    })
    write(outcome)
    return
  }

  const opened = await MultiRunner.open({
    root: message.root,
    runnerId: message.runnerId,
    settings: settings(message.leaseMs),
  })
  if (!opened.ok) {
    write(opened)
    process.exit(2)
  }
  const claimed = MultiRunner.claimItem({
    root: message.root,
    item: message.item,
    runnerId: message.runnerId,
    settings: settings(message.leaseMs),
  })
  write(claimed)
  // The runner heartbeat is unref'd by design; this keeps the process alive as
  // the owner until the parent sends SIGKILL.
  const keep = setInterval(() => {}, 1_000)
  const stop = () => {
    clearInterval(keep)
    MultiRunner.close(message.root, message.runnerId)
    process.exit(0)
  }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
}

main().catch((error) => {
  write({ ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error) })
  process.exit(1)
})
