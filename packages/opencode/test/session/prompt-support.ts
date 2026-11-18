// Shared fixtures for the session prompt suites. Each suite imports from
// here so the testEffect instance, the mock-restore hook and the log config
// exist exactly once per test file.
export { NodeFileSystem } from "@effect/platform-node"
export { FetchHttpClient } from "effect/unstable/http"
export { afterEach, expect, mock, spyOn } from "bun:test"
export { Telemetry } from "@nocowboy/telemetry"
export { Cause, Effect, Exit, Fiber, Layer } from "effect"
export { default as path } from "path"
export { fileURLToPath, pathToFileURL } from "url"
export { Activity } from "@/nocowboy/session/activity"
export { ToolBusy } from "@/nocowboy/session/tool-busy" // nocowboy_change - bounded busy lease
export { GoalService } from "@/nocowboy/session/goal" // nocowboy_change - autopilot continuation
export { NamedError } from "@nocowboy/core/util/error"
export { Agent as AgentSvc } from "../../src/agent/agent"
export { Bus } from "../../src/bus"
export { TuiEvent } from "@/cli/cmd/tui/event"
export { RouteDirectiveFenced } from "@/session/route-event" // nocowboy_change - recovered fenced directive
export { Command } from "../../src/command"
export { Config } from "@/config/config"
export { LSP } from "@/lsp/lsp"
export { MCP } from "../../src/mcp"
export { Permission } from "../../src/permission"
export { Plugin } from "../../src/plugin"
export { Provider as ProviderSvc } from "@/provider/provider"
export { Env } from "../../src/env"
export { Git } from "../../src/git"
export { Image } from "../../src/image/image"
export { ModelID, ProviderID } from "../../src/provider/schema"
export { Question } from "../../src/question"
export { Todo } from "../../src/session/todo"
export { Session } from "@/session/session"
export { SessionMessageTable } from "../../src/session/session.sql"
export { LLM } from "../../src/session/llm"
export { MessageV2 } from "../../src/session/message-v2"
export { AppFileSystem } from "@nocowboy/core/filesystem"
export { SessionCompaction } from "../../src/session/compaction"
export { SessionSummary } from "../../src/session/summary"
export { Instruction } from "../../src/session/instruction"
export { SessionProcessor } from "../../src/session/processor"
export { SessionPrompt } from "../../src/session/prompt"
export {
  BACKLOG_IMPORT_REJECTION,
  issueBacklogImportApproval,
  resetBacklogImportApprovals,
} from "@/nocowboy/roadmap/backlog-import-guard"
export { formatBacklogImportRequest, formatBacklogScope } from "@/nocowboy/roadmap/backlog-scope"
export { SessionRevert } from "../../src/session/revert"
export { SessionRunState } from "../../src/session/run-state"
export { MessageID, PartID, SessionID } from "../../src/session/schema"
export { SessionStatus } from "../../src/session/status"
export { SessionV2 } from "../../src/v2/session"
export { Skill } from "../../src/skill"
export { SystemPrompt } from "../../src/session/system"
export { Shell } from "../../src/shell/shell"
export { Snapshot } from "../../src/snapshot"
export { ToolRegistry } from "@/tool/registry"
export { Truncate } from "@/tool/truncate"
export * as Log from "@nocowboy/core/util/log"
export { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
export * as Database from "../../src/storage/db"
export { Storage } from "../../src/storage/storage"
export { Ripgrep } from "../../src/file/ripgrep"
export { Format } from "../../src/format"
export { Reference } from "../../src/reference/reference"
export { provideTmpdirInstance, provideTmpdirServer } from "../fixture/fixture"
export { makeHttp } from "../fixture/session-http"
export { pollWithTimeout, testEffect } from "../lib/effect"
export { httpError, reply, TestLLMServer } from "../lib/llm-server"
export { SyncEvent } from "@/sync"
export { RuntimeFlags } from "@/effect/runtime-flags"
export { BackgroundJob } from "@/background/job"
export { EventV2Bridge } from "@/event-v2-bridge"

export { ref, defer, waitFor, withSh, it, unix } from "./prompt-support-effect"
export {
  assistantDirectiveLines,
  capturedRequest,
  toolPart,
  completedTool,
  errorTool,
  type CapturedMessage,
  type CompletedToolPart,
  type ErrorToolPart,
} from "./prompt-capture"
export { cfg, providerCfg, routedCfg, subagentCfg } from "./prompt-cfg"
export { user, seed, addSubtask, boot } from "./prompt-session"
export { hangUntilAborted } from "./prompt-tool-hang"
export { BACKLOG_PROOF, seedBacklog, localAnswerText, exists } from "./prompt-backlog-support"
