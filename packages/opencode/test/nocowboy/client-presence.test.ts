import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { LiveRuns } from "@/session/live-runs"
import { ClientPresence, type IdleEvent } from "@/server/client-presence"
import { ClientId } from "@/server/client-id"
import { GoalService } from "@/nocowboy/session/goal"
import { OrphanStop } from "@/nocowboy/session/orphan-stop"

const KEY = "presence-test-session"

async function waitFor(check: () => boolean, message: string, timeout = 2000) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error(message)
    await Bun.sleep(5)
  }
}

describe("ClientPresence", () => {
  beforeEach(() => {
    OrphanStop.reset()
    LiveRuns.reset()
    process.env.NOCOWBOY_CLIENT_GRACE_MS = "0"
    process.env.NOCOWBOY_ORPHAN_STOP = "1"
  })

  afterEach(() => {
    OrphanStop.reset()
    LiveRuns.reset()
    delete process.env.NOCOWBOY_CLIENT_GRACE_MS
    delete process.env.NOCOWBOY_ORPHAN_STOP
    delete process.env.NOCOWBOY_GOALS_DIR
  })

  it("counts every subscription and ignores a double release", () => {
    const first = ClientPresence.attach()
    const second = ClientPresence.attach()
    expect(ClientPresence.count()).toBe(2)
    first()
    first()
    expect(ClientPresence.count()).toBe(1)
    expect(ClientPresence.present()).toBe(true)
    second()
    expect(ClientPresence.count()).toBe(0)
    expect(ClientPresence.present()).toBe(false)
  })

  it("fires idle only after the LAST client leaves", async () => {
    let fired = 0
    ClientPresence.onIdle(() => {
      fired += 1
    })
    const first = ClientPresence.attach()
    const second = ClientPresence.attach()
    first()
    await Bun.sleep(10)
    expect(fired).toBe(0)
    second()
    await waitFor(() => fired === 1, "idle did not fire after the last release")
  })

  it("emits exactly one all-clients-gone event when two projects close together", async () => {
    process.env.NOCOWBOY_CLIENT_GRACE_MS = "20"
    const events: IdleEvent[] = []
    ClientPresence.onIdle((event) => events.push(event))
    const a = ClientPresence.attach("/p-a", "w-a")
    const b = ClientPresence.attach("/p-b", "w-b")
    a()
    b()
    await Bun.sleep(80)
    // The first timer must not declare all-clients-gone while the second
    // project is still inside its own grace period.
    expect(events.filter((event) => event.allClientsGone)).toHaveLength(1)
    expect(events.map((event) => event.project).sort()).toEqual(["/p-a", "/p-b"])
  })

  it("absorbs a reconnect inside the grace period", async () => {
    process.env.NOCOWBOY_CLIENT_GRACE_MS = "40"
    let fired = 0
    ClientPresence.onIdle(() => {
      fired += 1
    })
    const release = ClientPresence.attach()
    release()
    const reconnect = ClientPresence.attach()
    await Bun.sleep(80)
    expect(fired).toBe(0)
    reconnect()
    await waitFor(() => fired === 1, "idle did not fire after the reconnect left")
  })
})

describe("OrphanStop", () => {
  let goals: string

  beforeEach(() => {
    OrphanStop.reset()
    LiveRuns.reset()
    goals = mkdtempSync(path.join(tmpdir(), "nocowboy-orphan-goals-"))
    process.env.NOCOWBOY_GOALS_DIR = goals
    process.env.NOCOWBOY_CLIENT_GRACE_MS = "0"
    process.env.NOCOWBOY_ORPHAN_STOP = "1"
  })

  afterEach(() => {
    OrphanStop.reset()
    LiveRuns.reset()
    delete process.env.NOCOWBOY_CLIENT_GRACE_MS
    delete process.env.NOCOWBOY_ORPHAN_STOP
    delete process.env.NOCOWBOY_GOALS_DIR
    rmSync(goals, { recursive: true, force: true })
  })

  it("stamps a goal with the client of the current request", async () => {
    await Effect.runPromise(
      Effect.sync(() => GoalService.set("ctx-goal", "goal", 5, true, false)).pipe(
        Effect.provideService(ClientId.Ref, "window-x"),
      ),
    )
    expect(GoalService.get("ctx-goal")?.client).toBe("window-x")
  })

  it("pauses armed goals and leaves paused ones alone", async () => {
    GoalService.set(KEY, "roadmap", 10, true, true)
    GoalService.set("already-paused", "goal", 5, false, false)

    const result = await OrphanStop.stop()

    expect(result.paused).toEqual([KEY])
    expect(GoalService.get(KEY)?.auto).toBe(false)
    expect(GoalService.get("already-paused")?.auto).toBe(false)
  })

  it("interrupts every in-flight runner", async () => {
    const cancelled: string[] = []
    LiveRuns.register("run-a", Effect.sync(() => void cancelled.push("run-a")))
    LiveRuns.register("run-b", Effect.sync(() => void cancelled.push("run-b")))

    const result = await OrphanStop.stop()

    expect(result.aborted.sort()).toEqual(["run-a", "run-b"])
    expect(cancelled.sort()).toEqual(["run-a", "run-b"])
    // The sweep owns the entries: a second call has nothing left to cancel.
    expect(LiveRuns.list()).toEqual([])
    expect(await OrphanStop.stop()).toEqual({ paused: [], aborted: [] })
  })

  it("stops only the runs of the project whose last window closed", async () => {
    const cancelled: string[] = []
    GoalService.set("goal-a", "roadmap", 10, true, true, undefined, undefined, "window-a", "/project-a")
    GoalService.set("goal-b", "roadmap", 10, true, true, undefined, undefined, "window-b", "/project-b")
    LiveRuns.register("run-a", Effect.sync(() => void cancelled.push("run-a")), "/project-a")
    LiveRuns.register("run-b", Effect.sync(() => void cancelled.push("run-b")), "/project-b")

    const result = await OrphanStop.projectGone("/project-a")

    expect(result.paused).toEqual(["goal-a"])
    expect(result.aborted).toEqual(["run-a"])
    expect(GoalService.get("goal-a")?.auto).toBe(false)
    expect(GoalService.get("goal-b")?.auto).toBe(true)
    expect(cancelled).toEqual(["run-a"])
    // The other project's run is untouched and stays registered.
    expect(LiveRuns.list()).toEqual(["run-b"])
  })

  it("stops two projects that close at the same time", async () => {
    GoalService.set("goal-a", "roadmap", 10, true, true, undefined, undefined, "window-a", "/project-a")
    GoalService.set("goal-b", "roadmap", 10, true, true, undefined, undefined, "window-b", "/project-b")

    const [a, b] = await Promise.all([
      OrphanStop.projectGone("/project-a"),
      OrphanStop.projectGone("/project-b"),
    ])

    expect(a.paused).toEqual(["goal-a"])
    expect(b.paused).toEqual(["goal-b"])
    expect(GoalService.get("goal-a")?.auto).toBe(false)
    expect(GoalService.get("goal-b")?.auto).toBe(false)
  })

  it("keeps a project running while another window of that project is open", async () => {
    OrphanStop.watch()
    GoalService.set("goal-a", "roadmap", 10, true, true, undefined, undefined, "window-a", "/project-a")
    GoalService.set("goal-b", "roadmap", 10, true, true, undefined, undefined, "window-b", "/project-b")
    const first = ClientPresence.attach("/project-a", "window-a")
    const second = ClientPresence.attach("/project-a", "window-a2")
    const other = ClientPresence.attach("/project-b", "window-b")

    // The window that armed the run dies, but the project is still open.
    first()
    await Bun.sleep(20)
    expect(GoalService.get("goal-a")?.auto).toBe(true)
    expect(ClientPresence.present()).toBe(true)

    // Closing the project's last window stops its work and nothing else.
    second()
    await waitFor(() => GoalService.get("goal-a")?.auto === false, "project-a goal was not paused")
    expect(GoalService.get("goal-b")?.auto).toBe(true)
    expect(ClientPresence.countOf("/project-b")).toBe(1)
    other()
  })

  it("runs the sweep when the last client disconnects", async () => {
    OrphanStop.watch()
    GoalService.set(KEY, "roadmap", 10, true, true)

    const release = ClientPresence.attach()
    release()

    await waitFor(() => GoalService.get(KEY)?.auto === false, "goal was not paused on client loss")
  })
})
