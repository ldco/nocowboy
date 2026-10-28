import { createSseParser } from "./sse"
import type {
  PermissionReply,
  PermissionRequest,
  ProjectInfo,
  QuestionRequest,
  SessionInfo,
  SessionStatusMap,
  WireEvent,
  WithParts,
} from "./types"

export const DIRECTORY_HEADER = "x-nocowboy-directory"

export class ApiError extends Error {
  readonly status: number
  readonly body: string

  constructor(method: string, path: string, status: number, body: string) {
    super(`${method} ${path} failed: ${status} ${body.slice(0, 200)}`)
    this.name = "ApiError"
    this.status = status
    this.body = body
  }
}

export type EventHandler = (event: WireEvent) => void

export type ApiClient = {
  readonly baseUrl: string
  getDirectory(): string | undefined
  setDirectory(directory: string | undefined): void
  listProjects(): Promise<ProjectInfo[]>
  listSessions(): Promise<SessionInfo[]>
  sessionStatuses(): Promise<SessionStatusMap>
  listPermissions(): Promise<PermissionRequest[]>
  listQuestions(): Promise<QuestionRequest[]>
  messages(sessionID: string): Promise<WithParts[]>
  replyPermission(requestID: string, reply: PermissionReply): Promise<boolean>
  replyQuestion(requestID: string, answers: string[][]): Promise<boolean>
  rejectQuestion(requestID: string): Promise<boolean>
  abortSession(sessionID: string): Promise<boolean>
  /** Opens GET /event and resolves when the stream closes. */
  subscribeEvents(onEvent: EventHandler, signal?: AbortSignal): Promise<void>
}

export type ApiClientOptions = {
  baseUrl?: string
  fetch?: typeof fetch
}

function defaultBaseUrl() {
  if (typeof location !== "undefined" && location.origin && location.origin !== "null") return location.origin
  return "http://127.0.0.1:4096"
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/+$/, "")
  const fetchImpl = options.fetch ?? fetch
  let directory: string | undefined

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    // The server decodes this header in instance-context.ts, so encode the
    // path — a raw non-ASCII worktree path would be rejected by fetch().
    if (directory) headers.set(DIRECTORY_HEADER, encodeURIComponent(directory))
    if (init.body !== undefined) headers.set("content-type", "application/json")
    const response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers })
    if (!response.ok) {
      const body = await response.text().catch(() => "")
      throw new ApiError(init.method ?? "GET", path, response.status, body)
    }
    return response
  }

  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    return (await (await request(path, init)).json()) as T
  }

  return {
    baseUrl,
    getDirectory: () => directory,
    setDirectory(next) {
      directory = next
    },
    listProjects: () => json<ProjectInfo[]>("/project"),
    listSessions: () => json<SessionInfo[]>("/session"),
    sessionStatuses: () => json<SessionStatusMap>("/session/status"),
    listPermissions: () => json<PermissionRequest[]>("/permission"),
    listQuestions: () => json<QuestionRequest[]>("/question"),
    messages: (sessionID) => json<WithParts[]>(`/session/${encodeURIComponent(sessionID)}/message`),
    replyPermission: (requestID, reply) =>
      json<boolean>(`/permission/${encodeURIComponent(requestID)}/reply`, {
        method: "POST",
        body: JSON.stringify({ reply }),
      }),
    replyQuestion: (requestID, answers) =>
      json<boolean>(`/question/${encodeURIComponent(requestID)}/reply`, {
        method: "POST",
        body: JSON.stringify({ answers }),
      }),
    rejectQuestion: (requestID) =>
      json<boolean>(`/question/${encodeURIComponent(requestID)}/reject`, { method: "POST" }),
    abortSession: (sessionID) =>
      json<boolean>(`/session/${encodeURIComponent(sessionID)}/abort`, { method: "POST" }),
    async subscribeEvents(onEvent, signal) {
      const response = await request("/event", {
        headers: { accept: "text/event-stream" },
        signal,
      })
      const body = response.body
      if (!body) throw new Error("GET /event returned no body")
      const reader = body.getReader()
      const decoder = new TextDecoder()
      const parser = createSseParser((data) => {
        let parsed: unknown
        try {
          parsed = JSON.parse(data)
        } catch {
          return
        }
        if (!parsed || typeof parsed !== "object") return
        const event = parsed as WireEvent
        if (typeof event.type !== "string" || !event.properties) return
        onEvent(event)
      })

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          parser.feed(decoder.decode(value, { stream: true }))
        }
        parser.feed(decoder.decode())
        parser.flush()
      } catch (error) {
        if (signal?.aborted) return
        throw error
      } finally {
        reader.releaseLock()
      }
    },
  }
}
