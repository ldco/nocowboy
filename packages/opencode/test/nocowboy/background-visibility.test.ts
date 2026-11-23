import { describe, expect } from "bun:test"
import { Cause, Effect, Exit, Layer } from "effect"
import { Config } from "@/config/config"
import { Shell } from "../../src/shell/shell"
import { ShellTool } from "../../src/tool/shell"
import { Truncate } from "@/tool/truncate"
import { SessionID, MessageID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { Plugin } from "../../src/plugin"
import { testEffect } from "../lib/effect"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import type { Tool } from "@/tool/tool"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Agent } from "../../src/agent/agent"

// A process started through the shell tool is registered nowhere: the human sees
// only a slow machine. The tool must refuse background forms and point at
// background_process, which is the one transport that renders in the sidebar.
// Canon: .nocowboy/rules/long-run-output.md.

const shellLayer = Layer.mergeAll(
  CrossSpawnSpawner.defaultLayer,
  AppFileSystem.defaultLayer,
  Plugin.defaultLayer,
  Truncate.defaultLayer,
  Config.defaultLayer,
  Agent.defaultLayer,
  RuntimeFlags.defaultLayer,
)
const it = testEffect(shellLayer)

const ctx = {
  sessionID: SessionID.make("ses_background_visibility"),
  messageID: MessageID.make("msg_background_visibility"),
  callID: "",
  agent: "code",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const run = Effect.fn("BackgroundVisibility.run")(function* (command: string) {
  const info = yield* ShellTool
  const tool = yield* info.init()
  return yield* tool.execute({ command, description: "background visibility" }, ctx as Tool.Context)
})

const outcome = (directory: string, command: string) =>
  run(command).pipe(
    Effect.exit,
    Effect.map((exit) => ({
      failed: Exit.isFailure(exit),
      error: Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "",
    })),
    provideInstance(directory),
  )

Shell.acceptable.reset()

const denied = [
  "sleep 30 &",
  "sleep 30 &!",
  "nohup sleep 1",
  "setsid sleep 1",
  "disown",
  "systemd-run --user --scope -- sleep 1",
  "(sleep 1 &)",
  "x=$(echo hi &)",
]

describe("shell tool refuses work outside the TUI registry", () => {
  for (const command of denied) {
    it.live(`refuses ${JSON.stringify(command)}`, () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const result = yield* outcome(dir, command)
        expect(result.failed).toBe(true)
        expect(result.error).toContain("background_process")
        expect(result.error).toContain("long-run-output.md")
      }),
    )
  }

  // `&` inside quotes, heredocs, regexes and the `&&` operator is data, not a
  // background request; refusing those would break ordinary commands.
  const allowed = [
    "true && true",
    'echo "a & b"',
    "grep '&' /dev/null",
    "sed 's/&/X/' /dev/null",
    "cat <<'E'\na & b\nE",
    "true > /dev/null 2>&1",
  ]
  for (const command of allowed) {
    it.live(`allows ${JSON.stringify(command)}`, () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const result = yield* outcome(dir, command)
        expect(result.failed).toBe(false)
      }),
    )
  }
})
