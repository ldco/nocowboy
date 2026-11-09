import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Command } from "../../src/command"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(Command.defaultLayer, CrossSpawnSpawner.defaultLayer))

describe("/audit command", () => {
  it.live("is registered as the project-audit command", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const command = yield* Command.Service
          const listed = (yield* command.list()).find((item) => item.name === "audit")
          expect(listed).toBeDefined()
          expect(listed?.description).toContain("docs/audit/<date>-project-audit.md")

          const cmd = yield* command.get("audit")
          expect(cmd).toBeDefined()
          const template = yield* Effect.promise(async () => cmd?.template)
          // The harness intercepts the command deterministically; the template
          // is only the fallback and must not invent a manual audit procedure.
          expect(template).toContain("agent pass over the routed code cells")
          expect(template).toContain("docs/audit/<date>-project-audit.md")
          expect(template).toContain("do NOT try to emulate it by hand")
        }),
      { git: true },
    ),
  )
})
