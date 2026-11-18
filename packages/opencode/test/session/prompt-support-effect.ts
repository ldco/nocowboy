import { NodeFileSystem } from "@effect/platform-node"
import { FetchHttpClient } from "effect/unstable/http"
// kilocode_change start
import { afterEach, expect, mock, spyOn } from "bun:test"
import { Telemetry } from "@nocowboy/telemetry"
// kilocode_change end
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import path from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { Activity } from "@/nocowboy/session/activity"
import { ToolBusy } from "@/nocowboy/session/tool-busy" // nocowboy_change - bounded busy lease
import { GoalService } from "@/nocowboy/session/goal" // nocowboy_change - autopilot continuation
import { NamedError } from "@nocowboy/core/util/error"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { Bus } from "../../src/bus"
import { TuiEvent } from "@/cli/cmd/tui/event"
import { RouteDirectiveFenced } from "@/session/route-event" // nocowboy_change - recovered fenced directive
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "@/session/session"
import { SessionMessageTable } from "../../src/session/session.sql"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import {
  BACKLOG_IMPORT_REJECTION,
  issueBacklogImportApproval,
  resetBacklogImportApprovals,
} from "@/nocowboy/roadmap/backlog-import-guard"
import { formatBacklogImportRequest, formatBacklogScope } from "@/nocowboy/roadmap/backlog-scope"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionV2 } from "../../src/v2/session"
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "../../src/shell/shell"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import * as Log from "@nocowboy/core/util/log"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import * as Database from "../../src/storage/db"
import { Storage } from "../../src/storage/storage"
import { Ripgrep } from "../../src/file/ripgrep"
import { Format } from "../../src/format"
import { Reference } from "../../src/reference/reference"
import { provideTmpdirInstance, provideTmpdirServer } from "../fixture/fixture"
import { makeHttp } from "../fixture/session-http"
import { pollWithTimeout, testEffect } from "../lib/effect"
import { httpError, reply, TestLLMServer } from "../lib/llm-server"
import { SyncEvent } from "@/sync"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { BackgroundJob } from "@/background/job"
import { EventV2Bridge } from "@/event-v2-bridge"

void Log.init({ print: false })
export const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

export function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// kilocode_change start - make timing-sensitive prompt tests wait on observable state
export const waitFor = <A, E, R>(label: string, run: Effect.Effect<A | undefined, E, R>) =>
  Effect.gen(function* () {
    const end = Date.now() + 5_000
    while (Date.now() < end) {
      const result = yield* run
      if (result !== undefined) return result
      yield* Effect.sleep(20)
    }
    throw new Error(`timed out waiting for ${label}`)
  })
// kilocode_change end

export function withSh<A, E, R>(fx: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.SHELL
      process.env.SHELL = "/bin/sh"
      Shell.preferred.reset()
      return prev
    }),
    () => fx(),
    (prev) =>
      Effect.sync(() => {
        if (prev === undefined) delete process.env.SHELL
        else process.env.SHELL = prev
        Shell.preferred.reset()
      }),
  )
}

export const it = testEffect(makeHttp())
export const unix = process.platform !== "win32" ? it.live : it.live.skip

// kilocode_change start - restore any spies between tests so review telemetry spy never leaks
afterEach(() => {
  mock.restore()
})
// kilocode_change end
