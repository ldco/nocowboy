/**
 * Surface test for the telemetry stub.
 *
 * The package is intentionally inert: every function is a no-op and reports
 * "disabled" — NoCowboy sends telemetry nowhere. The previous suite tested a
 * removed client (4 of 15 tests failed, and the package ran in no pipeline), so
 * it was replaced by this contract test.
 */
import { describe, expect, test } from "bun:test"
import { Identity } from "../identity.js"
import { TelemetryEvent } from "../events.js"
import { Telemetry } from "../telemetry.js"

describe("telemetry stub surface", () => {
  test("identity reports a development id and no user", async () => {
    expect(Identity.getDistinctId()).toBe("nocowboy-dev")
    expect(await Identity.getMachineId()).toBe("nocowboy-dev")
    expect(Identity.getUserId()).toBeUndefined()
    expect(Identity.getOrganizationId()).toBeUndefined()
  })

  test("identity setters and lifecycle calls are no-ops", async () => {
    expect(() => Identity.setDataPath()).not.toThrow()
    expect(() => Identity.setOrganizationId()).not.toThrow()
    expect(() => Identity.reset()).not.toThrow()
    await Identity.updateFromKiloAuth()
    expect(Identity.getOrganizationId()).toBeUndefined()
  })

  test("telemetry is disabled and every call is a no-op", async () => {
    expect(Telemetry.isEnabled()).toBe(false)
    expect(() => Telemetry.setEnabled()).not.toThrow()
    expect(() => Telemetry.track("nocowboy.test", { any: "value" })).not.toThrow()
    expect(() => Telemetry.trackCliStart()).not.toThrow()
    expect(() => Telemetry.trackCliExit(0)).not.toThrow()
    expect(() => Telemetry.trackSessionStart()).not.toThrow()
    expect(() => Telemetry.trackSessionEnd()).not.toThrow()
    expect(() => Telemetry.trackSessionMessage()).not.toThrow()
    expect(() =>
      Telemetry.trackLlmCompletion({
        taskId: "t",
        apiProvider: "p",
        modelId: "m",
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cost: 0,
        completionTime: 0,
      }),
    ).not.toThrow()
    await Telemetry.init()
  })

  test("event names are defined and namespaced", () => {
    for (const event of [
      TelemetryEvent.CLI_START,
      TelemetryEvent.CLI_EXIT,
      TelemetryEvent.SESSION_START,
      TelemetryEvent.SESSION_END,
      TelemetryEvent.SESSION_MESSAGE,
      TelemetryEvent.LLM_COMPLETION,
      TelemetryEvent.COMMAND_USED,
      TelemetryEvent.TOOL_USED,
      TelemetryEvent.AGENT_USED,
      TelemetryEvent.SUGGESTION_SHOWN,
      TelemetryEvent.SUGGESTION_ACCEPTED,
      TelemetryEvent.INDEXING_STARTED,
      TelemetryEvent.INDEXING_COMPLETED,
      TelemetryEvent.INDEXING_FILE_COUNT,
    ]) {
      expect(typeof event).toBe("string")
      expect(event.startsWith("nocowboy.")).toBe(true)
    }
  })

  test("session and state events are no-ops too", () => {
    expect(() => Telemetry.trackCommandUsed()).not.toThrow()
    expect(() => Telemetry.trackToolUsed()).not.toThrow()
    expect(() => Telemetry.trackAgentUsed()).not.toThrow()
    expect(() => Telemetry.trackPlanFollowup()).not.toThrow()
    expect(() => Telemetry.trackError()).not.toThrow()
  })
})
