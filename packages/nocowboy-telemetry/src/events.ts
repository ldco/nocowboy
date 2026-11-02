export enum TelemetryEvent {
  CLI_START = "nocowboy.cli.start",
  CLI_EXIT = "nocowboy.cli.exit",
  SESSION_START = "nocowboy.session.start",
  SESSION_END = "nocowboy.session.end",
  SESSION_MESSAGE = "nocowboy.session.message",
  // Developer mode (NOCOWBOY_DEV_MODE) attaches a per-turn outcome tag to
  // LLM_COMPLETION / TOOL_USED so model families can be compared on real runs.
  LLM_COMPLETION = "nocowboy.llm.completion",
  COMMAND_USED = "nocowboy.command.used",
  TOOL_USED = "nocowboy.tool.used",
  AGENT_USED = "nocowboy.agent.used",
  PLAN_FOLLOWUP = "nocowboy.plan.followup",
  SUGGESTION_SHOWN = "nocowboy.suggestion.shown",
  SUGGESTION_ACCEPTED = "nocowboy.suggestion.accepted",
  INDEXING_STARTED = "nocowboy.indexing.started",
  INDEXING_COMPLETED = "nocowboy.indexing.completed",
  INDEXING_FILE_COUNT = "nocowboy.indexing.file_count",
  INDEXING_BATCH_RETRY = "nocowboy.indexing.batch_retry",
  INDEXING_ERROR = "nocowboy.indexing.error",
  SHARE_CREATED = "nocowboy.share.created",
  SHARE_DELETED = "nocowboy.share.deleted",
  MCP_SERVER_CONNECTED = "nocowboy.mcp.connected",
  MCP_SERVER_ERROR = "nocowboy.mcp.error",
  REMOTE_CONNECTION_OPENED = "nocowboy.remote.opened",
  AUTH_SUCCESS = "nocowboy.auth.success",
  AUTH_LOGOUT = "nocowboy.auth.logout",
  TELEMETRY_DISABLED = "nocowboy.telemetry.disabled",
  FEEDBACK_SUBMITTED = "nocowboy.feedback.submitted",
  ERROR = "nocowboy.error",
}

/**
 * Outcome of one model turn (one assistant step) as observed by the harness.
 *
 * - `clean`    — the model emitted tool calls and every one parsed and executed.
 * - `loose`    — tool calls parsed but at least one failed to execute (or never
 *                completed before the step ended).
 * - `no-call`  — the model produced text/reasoning only; it never attempted a tool call.
 * - `malformed`— the model attempted a tool call, but the arguments could not be
 *                parsed into a valid call (SDK `invalid` tool-call, or an input
 *                stream that ended without a parsed call).
 *
 * Developer mode is the only consumer; the event enum above exists so the tag
 * has a single, typed source of truth.
 */
export enum DevModeOutcome {
  Clean = "clean",
  Loose = "loose",
  NoCall = "no-call",
  Malformed = "malformed",
}

/** Outcome payload attached to `LLM_COMPLETION` when developer mode is on. */
export interface LlmCompletionOutcome {
  outcome: DevModeOutcome
  toolCallCount: number
  successfulToolCallCount: number
}

/** Outcome payload attached to `TOOL_USED` when developer mode is on. */
export interface ToolUsedOutcome {
  outcome: DevModeOutcome
  tool: string
  callID: string
}
