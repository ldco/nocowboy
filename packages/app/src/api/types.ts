/** Wire types for the NoCowboy HTTP API. Mirrors the schemas in
 *  packages/opencode/src/server/routes/instance/httpapi/groups. */

export type ProjectInfo = {
  id: string
  worktree: string
  name?: string
  vcs?: string
  time?: unknown
  sandboxes?: string[]
  [key: string]: unknown
}

export type SessionModel = {
  id: string
  providerID: string
  variant?: string
}

export type SessionInfo = {
  id: string
  slug: string
  projectID: string
  directory: string
  title: string
  cost?: number
  model?: SessionModel
  time?: { created?: number; updated?: number; [key: string]: unknown }
  [key: string]: unknown
}

export type SessionStatus =
  | { type: "idle" }
  | { type: "busy"; stall?: unknown }
  | { type: "retry"; attempt: number; message: string; next: number; [key: string]: unknown }
  | { type: "offline"; requestID: string; message: string }
  | { type: string; [key: string]: unknown }

export type SessionStatusMap = Record<string, SessionStatus>

export type PermissionReply = "once" | "always" | "reject"

export type PermissionRequest = {
  id: string
  sessionID: string
  permission: string
  patterns: string[]
  metadata: Record<string, unknown>
  always: string[]
  tool?: { messageID: string; callID: string }
}

export type QuestionOption = {
  label: string
  description: string
  labelKey?: string
  descriptionKey?: string
  mode?: string
}

export type QuestionInfo = {
  question: string
  header: string
  options: QuestionOption[]
  multiple?: boolean
  custom?: boolean
  questionKey?: string
  headerKey?: string
}

export type QuestionRequest = {
  id: string
  sessionID: string
  questions: QuestionInfo[]
  blocking?: boolean
  tool?: { messageID: string; callID: string }
}

export type Part = {
  id: string
  sessionID: string
  messageID: string
  type: string
  text?: string
  synthetic?: boolean
  tool?: string
  callID?: string
  state?: {
    status: "pending" | "running" | "completed" | "error"
    input?: Record<string, unknown>
    raw?: string
    title?: string
    output?: string
    error?: string
    metadata?: Record<string, unknown>
    time?: Record<string, number>
    attachments?: unknown[]
  }
  files?: string[]
  filename?: string
  url?: string
  mime?: string
  hash?: string
  [key: string]: unknown
}

export type WithParts = {
  info: {
    id: string
    sessionID: string
    role: "user" | "assistant" | string
    modelID?: string
    providerID?: string
    cost?: number
    [key: string]: unknown
  }
  parts: Part[]
}

/** A bus event as delivered by GET /event. `id` is the bus payload id and is
 *  stable across replays, which is what the reducer dedupes deltas by. */
export type WireEvent = {
  id?: string
  type: string
  properties: Record<string, any>
}

/** Exact `PromptPayload` shape from
 *  `packages/opencode/src/session/prompt.ts` (`PromptInput` without
 *  `sessionID`, which is carried by the path). */
export type PromptModelRef = { providerID: string; modelID: string }

export type PromptTextPart = {
  type: "text"
  text: string
  synthetic?: boolean
  ignored?: boolean
}

export type PromptFilePart = {
  type: "file"
  mime: string
  filename?: string
  /** `data:` URL for a phone attachment; the server normalises images. */
  url: string
}

export type PromptAgentPart = {
  type: "agent"
  name: string
  source?: { value: string; start: number; end: number }
}

export type PromptSubtaskPart = {
  type: "subtask"
  prompt: string
  description: string
  agent: string
  model?: PromptModelRef
  command?: string
}

export type PromptPart = PromptTextPart | PromptFilePart | PromptAgentPart | PromptSubtaskPart

export type PromptPayload = {
  parts: PromptPart[]
  model?: PromptModelRef
  agent?: string
  messageID?: string
  noReply?: boolean
  variant?: string
}

export type SessionCreateModel = {
  id: string
  providerID: string
  variant?: string
}

export type SessionCreateInput = {
  title?: string
  agent?: string
  model?: SessionCreateModel
  parentID?: string
  platform?: string
}

/** `Provider.ListResult` from `provider/provider.ts`. */
export type ProviderModelInfo = {
  id: string
  name?: string
  [key: string]: unknown
}

export type ProviderInfo = {
  id: string
  name: string
  models: Record<string, ProviderModelInfo>
  [key: string]: unknown
}

export type ProviderCatalog = {
  all: ProviderInfo[]
  default: Record<string, string>
  connected: string[]
  failed: string[]
}

/** `Agent.Info` from `agent/agent.ts`. */
export type AgentInfo = {
  name: string
  displayName?: string
  description?: string
  mode: "subagent" | "primary" | "all" | string
  hidden?: boolean
  model?: { providerID: string; modelID: string }
  [key: string]: unknown
}
