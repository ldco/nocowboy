import { describe, expect, it } from "bun:test"
import { cancelRun, isRunActive, resumeCommand, stopCommand } from "@/nocowboy/components/run-control"

describe("isRunActive", () => {
  it("is true while autopilot is armed, even between turns", () => {
    expect(isRunActive({ auto: true, roadmap: true }, { type: "idle" })).toBe(true)
    expect(isRunActive({ auto: true }, undefined)).toBe(true)
  })

  it("is true for a busy or retrying turn without a goal", () => {
    expect(isRunActive(undefined, { type: "busy" })).toBe(true)
    expect(isRunActive(undefined, { type: "retry" })).toBe(true)
  })

  it("is false for a paused goal on an idle session", () => {
    expect(isRunActive({ auto: false, roadmap: true }, { type: "idle" })).toBe(false)
  })

  it("is false when nothing is known yet", () => {
    expect(isRunActive(undefined, undefined)).toBe(false)
    expect(isRunActive(undefined, { type: "offline" })).toBe(false)
  })
})

describe("stopCommand", () => {
  it("clears an armed roadmap run with /roadmap stop", () => {
    expect(stopCommand({ auto: true, roadmap: true })).toBe("roadmap")
  })

  it("clears an armed custom goal with /autopilot stop", () => {
    expect(stopCommand({ auto: true })).toBe("autopilot")
  })

  it("never clears a PAUSED goal — a stop must not destroy it", () => {
    expect(stopCommand({ auto: false, roadmap: true })).toBeUndefined()
    expect(stopCommand({ auto: false })).toBeUndefined()
  })

  it("has no goal command when there is no goal", () => {
    expect(stopCommand(undefined)).toBeUndefined()
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe("cancelRun", () => {
  it("aborts immediately and clears the goal only after the start request settles", async () => {
    const order: string[] = []
    const started = deferred<string>()

    const cancel = cancelRun({
      sessionID: "ses_1",
      inflight: started.promise.then((id) => {
        order.push("settled")
        return id
      }),
      resolveSession: () => "ses_1",
      abort: async (id) => {
        order.push(`abort:${id}`)
      },
      clear: async (id) => {
        order.push(`clear:${id}`)
      },
    })

    // The abort must not wait for the in-flight command to finish.
    await Promise.resolve()
    expect(order).toEqual(["abort:ses_1"])

    started.resolve("ses_1")
    await cancel
    expect(order).toEqual(["abort:ses_1", "settled", "clear:ses_1"])
  })

  it("learns the session id from the request when the launcher had none", async () => {
    const order: string[] = []
    let target: string | undefined
    const started = deferred<void>()

    const cancel = cancelRun({
      sessionID: undefined,
      inflight: started.promise,
      resolveSession: () => target,
      abort: async (id) => {
        order.push(`abort:${id}`)
      },
      clear: async (id) => {
        order.push(`clear:${id}`)
      },
    })

    target = "ses_new"
    started.resolve()
    // The id it acted on is returned so the launcher clears only its own target.
    expect(await cancel).toBe("ses_new")
    expect(order).toEqual(["abort:ses_new", "clear:ses_new"])
  })

  it("does nothing when no session was ever created", async () => {
    const order: string[] = []
    const result = await cancelRun({
      sessionID: undefined,
      inflight: Promise.resolve(undefined),
      resolveSession: () => undefined,
      abort: async (id) => {
        order.push(`abort:${id}`)
      },
      clear: async (id) => {
        order.push(`clear:${id}`)
      },
    })
    expect(result).toBeUndefined()
    expect(order).toEqual([])
  })

  it("aborts but never clears when the run has no goal command", async () => {
    const order: string[] = []
    await cancelRun({
      sessionID: "ses_1",
      inflight: undefined,
      resolveSession: () => undefined,
      abort: async (id) => {
        order.push(`abort:${id}`)
      },
    })
    expect(order).toEqual(["abort:ses_1"])
  })
})

describe("resumeCommand", () => {
  it("re-arms a paused roadmap goal with an EMPTY /roadmap argument", () => {
    // `/roadmap resume` runs one turn without setting auto; `/roadmap` with no
    // argument re-arms the existing goal. Same for the custom-goal command.
    expect(resumeCommand({ auto: false, roadmap: true })).toEqual({ command: "roadmap", arguments: "" })
    expect(resumeCommand({ auto: false })).toEqual({ command: "autopilot", arguments: "" })
  })

  it("has nothing to resume for an armed goal or no goal", () => {
    expect(resumeCommand({ auto: true, roadmap: true })).toBeUndefined()
    expect(resumeCommand(undefined)).toBeUndefined()
  })
})
