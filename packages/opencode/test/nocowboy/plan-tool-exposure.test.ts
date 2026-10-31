import { afterEach, describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Agent } from "../../src/agent/agent"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { ToolRegistry } from "../../src/tool/registry"
import { disposeAllInstances, provideTmpdirInstance } from "../fixture/fixture"
import * as CrossSpawnSpawner from "@nocowboy/core/cross-spawn-spawner"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(Agent.defaultLayer, ToolRegistry.defaultLayer, CrossSpawnSpawner.defaultLayer),
)
const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

afterEach(async () => {
  await disposeAllInstances()
})

describe("plan contract tool exposure", () => {
  it.live("exposes plan_exit to the planner only", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const agents = yield* Agent.Service
          const registry = yield* ToolRegistry.Service
          const ids = (name: string) =>
            Effect.gen(function* () {
              const agent = yield* agents.get(name)
              const tools = yield* registry.tools({ ...ref, agent })
              return tools.map((tool) => tool.id)
            })

          // The plan contract belongs to the planner: it is the only agent that
          // gets the plan file reminder, so it is the only one that may finalize.
          expect(yield* ids("planner")).toContain("plan_exit")
          // The architect answers questions and designs; a plan_exit tool in its
          // hands is what made it deliberate "use the plan or not".
          expect(yield* ids("architect")).not.toContain("plan_exit")
          expect(yield* ids("worker")).not.toContain("plan_exit")
          expect(yield* ids("reviewer")).not.toContain("plan_exit")
          expect(yield* ids("auto")).not.toContain("plan_exit")
        }),
      { git: true },
    ),
  )
})
