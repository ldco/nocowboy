import { ApiError, createApiClient, type ApiClient } from "../api/client"
import type {
  PermissionReply,
  PermissionRequest,
  ProjectInfo,
  QuestionRequest,
  SessionInfo,
  SessionStatus,
  WireEvent,
} from "../api/types"
import { modelLabel, SessionTimeline, type TimelineSnapshot } from "./timeline"

export type SessionRow = {
  id: string
  title: string
  status: SessionStatus
  model?: string
  cost: number
  pendingPermissions: number
  pendingQuestions: number
  /** Permissions + questions: everything the approvals tray can act on. */
  pendingApprovals: number
  updated: number
}

/** Mirrors the sidecar's `WAKE_COOLDOWN_MS`; the server is the authority. */
const DEFAULT_WAKE_COOLDOWN_MS = 30_000

export type WakePhase = "idle" | "sending" | "sent" | "failed"

export type WakeStatus = {
  /** The Wake button exists only while the control server is unreachable. */
  available: boolean
  phase: WakePhase
  /** Whole seconds until another wake is allowed; 0 when allowed now. */
  retryAfterSeconds: number
  error?: string
}

export type WakeOptions = {
  /** Base URL of the WoL sidecar, e.g. `http://raspberrypi.local:4098`. */
  url: string
  /** Shared secret sent as `Authorization: Bearer <token>`. */
  token: string
  /** Client-side cooldown mirroring the sidecar's 30s limit. */
  cooldownMs?: number
}

export type ControlSnapshot = {
  projects: ProjectInfo[]
  projectsLoaded: boolean
  directory?: string
  project?: ProjectInfo
  sessions: SessionRow[]
  sessionsLoaded: boolean
  openSessionID?: string
  sessionInfo?: SessionInfo
  timeline: TimelineSnapshot
  permissions: PermissionRequest[]
  questions: QuestionRequest[]
  streaming: boolean
  reconnecting: boolean
  /** True when a request failed below HTTP: the control server is unreachable. */
  unreachable: boolean
  wake: WakeStatus
  error?: string
}

export type ControlPlaneOptions = {
  api?: ApiClient
  directory?: string
  reconnectDelayMs?: number
  onDirectoryChange?: (directory: string | undefined) => void
  wake?: WakeOptions
  now?: () => number
}

function sessionStatus(statuses: Record<string, SessionStatus>, id: string): SessionStatus {
  return statuses[id] ?? { type: "idle" }
}

/** Browsers reject failed fetches with TypeError; Bun throws Error with a
 *  socket code. Both mean the control server could not be reached at all. */
const TRANSPORT_ERROR_CODES = new Set([
  "ConnectionRefused",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "FailedToOpenSocket",
])

function isTransportError(error: unknown): boolean {
  if (error instanceof TypeError) return true
  if (!(error instanceof Error)) return false
  const code = (error as { code?: unknown }).code
  return typeof code === "string" && TRANSPORT_ERROR_CODES.has(code)
}

export function deriveSessions(
  sessions: SessionInfo[],
  statuses: Record<string, SessionStatus>,
  permissions: PermissionRequest[],
  questions: QuestionRequest[],
): SessionRow[] {
  return sessions
    .map((session) => {
      const pendingPermissions = permissions.filter((item) => item.sessionID === session.id).length
      const pendingQuestions = questions.filter((item) => item.sessionID === session.id).length
      return {
        id: session.id,
        title: session.title,
        status: sessionStatus(statuses, session.id),
        model: modelLabel(session.model),
        cost: session.cost ?? 0,
        pendingPermissions,
        pendingQuestions,
        pendingApprovals: pendingPermissions + pendingQuestions,
        updated: session.time?.updated ?? session.time?.created ?? 0,
      }
    })
    .sort((a, b) => b.updated - a.updated)
}

export class ControlPlane {
  readonly api: ApiClient
  readonly #listeners = new Set<() => void>()
  readonly #timeline = new SessionTimeline()
  readonly #reconnectDelayMs: number
  readonly #onDirectoryChange?: (directory: string | undefined) => void
  readonly #wake?: WakeOptions
  readonly #wakeCooldownMs: number
  readonly #now: () => number

  #projects: ProjectInfo[] = []
  #projectsLoaded = false
  #directory?: string
  #project?: ProjectInfo
  #sessions: SessionInfo[] = []
  #sessionsLoaded = false
  #statuses: Record<string, SessionStatus> = {}
  #permissions: PermissionRequest[] = []
  #questions: QuestionRequest[] = []
  #openSessionID?: string
  #sessionInfo?: SessionInfo
  #streaming = false
  #reconnecting = false
  #unreachable = false
  #wakePhase: WakePhase = "idle"
  #wakeError?: string
  #wakeCooldownUntil = 0
  #wakeTimer?: ReturnType<typeof setTimeout>
  #streamAbort?: AbortController
  #streamGeneration = 0
  #disposed = false
  #reconnectTimer?: ReturnType<typeof setTimeout>
  #error?: string

  constructor(options: ControlPlaneOptions = {}) {
    this.api = options.api ?? createApiClient()
    this.#reconnectDelayMs = options.reconnectDelayMs ?? 750
    this.#onDirectoryChange = options.onDirectoryChange
    this.#wake = options.wake
    this.#wakeCooldownMs = options.wake?.cooldownMs ?? DEFAULT_WAKE_COOLDOWN_MS
    this.#now = options.now ?? (() => Date.now())
    if (options.directory) {
      this.#directory = options.directory
      this.api.setDirectory(options.directory)
    }
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  getSnapshot(): ControlSnapshot {
    return {
      projects: this.#projects,
      projectsLoaded: this.#projectsLoaded,
      directory: this.#directory,
      project: this.#project,
      sessions: deriveSessions(this.#sessions, this.#statuses, this.#permissions, this.#questions),
      sessionsLoaded: this.#sessionsLoaded,
      openSessionID: this.#openSessionID,
      sessionInfo: this.#sessionInfo,
      timeline: this.#timeline.snapshot(),
      permissions: this.#permissions,
      questions: this.#questions,
      streaming: this.#streaming,
      reconnecting: this.#reconnecting,
      unreachable: this.#unreachable,
      wake: {
        available: this.#unreachable && this.#wake !== undefined,
        phase: this.#wakePhase,
        retryAfterSeconds: this.#wakeRetryAfterSeconds(),
        error: this.#wakeError,
      },
      error: this.#error,
    }
  }

  async loadProjects(): Promise<void> {
    try {
      this.#projects = await this.api.listProjects()
      this.#projectsLoaded = true
      this.#reachable()
    } catch (error) {
      this.#fail(error)
    }
    this.#emit()
  }

  async selectProject(project: ProjectInfo): Promise<void> {
    this.#project = project
    this.#directory = project.worktree
    this.api.setDirectory(project.worktree)
    this.#onDirectoryChange?.(project.worktree)
    this.#sessions = []
    this.#sessionsLoaded = false
    this.#statuses = {}
    this.#permissions = []
    this.#questions = []
    this.#openSessionID = undefined
    this.#sessionInfo = undefined
    this.#timeline.reset()
    this.#emit()
    // /event is scoped by the directory header, so switching projects must
    // replace the stream rather than reuse the previous project's subscription.
    this.#restartStream()
    await this.refreshSessions()
  }

  /** Restores a previously chosen directory without a project record. */
  setDirectory(directory: string): void {
    this.#directory = directory
    this.api.setDirectory(directory)
    this.#emit()
  }

  /** Opens the SSE stream for screens that only need the list/tray (deep link). */
  connect(): void {
    this.#startStream()
  }

  #restartStream(): void {
    this.#streamGeneration++
    this.#streamAbort?.abort()
    this.#streamAbort = undefined
    if (this.#reconnectTimer !== undefined) clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = undefined
    this.#streaming = false
    this.#reconnecting = false
    this.#startStream()
  }

  async refreshSessions(): Promise<void> {
    if (!this.#directory) return
    try {
      const [sessions, statuses, permissions, questions] = await Promise.all([
        this.api.listSessions(),
        this.api.sessionStatuses(),
        this.api.listPermissions(),
        this.api.listQuestions(),
      ])
      this.#sessions = sessions
      this.#statuses = statuses
      this.#permissions = permissions
      this.#questions = questions
      this.#sessionsLoaded = true
      this.#reachable()
      if (this.#openSessionID) {
        this.#sessionInfo = sessions.find((session) => session.id === this.#openSessionID)
      }
    } catch (error) {
      this.#fail(error)
    }
    this.#emit()
  }

  async openSession(sessionID: string): Promise<void> {
    this.#openSessionID = sessionID
    if (this.#sessions.length === 0) await this.refreshSessions()
    this.#sessionInfo = this.#sessions.find((session) => session.id === sessionID)
    this.#timeline.reset()
    this.#emit()
    this.#startStream()
    await this.#refetchOpenSession()
    this.#emit()
  }

  closeSession(): void {
    this.#openSessionID = undefined
    this.#sessionInfo = undefined
    this.#timeline.reset()
    this.#emit()
  }

  async allowPermission(requestID: string): Promise<void> {
    await this.#permissionAction(requestID, "once")
  }

  async rejectPermission(requestID: string): Promise<void> {
    await this.#permissionAction(requestID, "reject")
  }

  async answerQuestion(requestID: string, answers: string[][]): Promise<void> {
    try {
      await this.api.replyQuestion(requestID, answers)
      this.#questions = this.#questions.filter((item) => item.id !== requestID)
      this.#reachable()
    } catch (error) {
      this.#fail(error)
      throw error
    }
    this.#emit()
  }

  async rejectQuestion(requestID: string): Promise<void> {
    try {
      await this.api.rejectQuestion(requestID)
      this.#questions = this.#questions.filter((item) => item.id !== requestID)
      this.#reachable()
    } catch (error) {
      this.#fail(error)
      throw error
    }
    this.#emit()
  }

  async abortSession(sessionID: string): Promise<void> {
    try {
      await this.api.abortSession(sessionID)
      this.#reachable()
    } catch (error) {
      this.#fail(error)
      throw error
    }
    this.#emit()
  }

  async abortOpenSession(): Promise<void> {
    if (!this.#openSessionID) return
    await this.abortSession(this.#openSessionID)
  }

  /**
   * Asks the always-on sidecar to send one magic packet. Deliberately only
   * offered while the control server is unreachable; the sidecar re-checks
   * auth and its own 30s rate limit, so this client-side guard is convenience.
   */
  async wakeWorkstation(): Promise<void> {
    const wake = this.#wake
    if (!wake || !this.#unreachable) return
    if (this.#wakeRetryAfterSeconds() > 0) return
    this.#wakePhase = "sending"
    this.#wakeError = undefined
    this.#emit()
    try {
      const response = await fetch(`${wake.url.replace(/\/+$/, "")}/wake`, {
        method: "POST",
        headers: { authorization: `Bearer ${wake.token}` },
        cache: "no-store",
      })
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("retry-after"))
        this.#startWakeCooldown(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.#wakeCooldownMs)
        this.#wakePhase = "failed"
        this.#wakeError = `The wake sidecar is rate limiting requests; retrying in ${this.#wakeRetryAfterSeconds()}s.`
      } else if (!response.ok) {
        this.#wakePhase = "failed"
        this.#wakeError = `The wake sidecar refused the request (${response.status}).`
      } else {
        this.#wakePhase = "sent"
        this.#startWakeCooldown(this.#wakeCooldownMs)
      }
    } catch {
      this.#wakePhase = "failed"
      this.#wakeError = "Could not reach the wake sidecar."
    }
    this.#emit()
  }

  dispose(): void {
    this.#disposed = true
    this.#streamGeneration++
    this.#streamAbort?.abort()
    this.#streamAbort = undefined
    if (this.#reconnectTimer !== undefined) clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = undefined
    this.#streaming = false
    if (this.#wakeTimer !== undefined) clearTimeout(this.#wakeTimer)
    this.#wakeTimer = undefined
    this.#listeners.clear()
  }

  async #permissionAction(requestID: string, reply: PermissionReply): Promise<void> {
    try {
      await this.api.replyPermission(requestID, reply)
      this.#permissions = this.#permissions.filter((item) => item.id !== requestID)
      this.#reachable()
    } catch (error) {
      this.#fail(error)
      throw error
    }
    this.#emit()
  }

  /**
   * Refills one message whose bodies the retention window dropped. Called from
   * the timeline's load affordance; a concurrent duplicate call is a no-op at
   * the transport level and idempotent at the store level (`hydrateMessage`).
   */
  async loadTimelineMessage(messageID: string): Promise<void> {
    const sessionID = this.#openSessionID
    if (!sessionID) return
    try {
      const message = await this.api.message(sessionID, messageID)
      if (this.#openSessionID !== sessionID) return
      if (this.#timeline.hydrateMessage(message)) this.#emit()
      this.#reachable()
    } catch (error) {
      this.#fail(error)
    }
  }

  async #refetchOpenSession(): Promise<void> {
    const sessionID = this.#openSessionID
    if (!sessionID) return
    try {
      const messages = await this.api.messages(sessionID)
      // A close/open race can switch the session while the request is in flight.
      if (this.#openSessionID !== sessionID) return
      this.#timeline.hydrate(messages)
      this.#reachable()
    } catch (error) {
      this.#fail(error)
    }
  }

  #startStream(): void {
    if (this.#disposed || this.#streaming) return
    if (!this.#directory) return
    this.#streaming = true
    this.#reconnecting = false
    const generation = ++this.#streamGeneration
    const abort = new AbortController()
    this.#streamAbort = abort
    this.#emit()

    void this.api
      .subscribeEvents((event) => this.#handleEvent(event), abort.signal)
      .catch((error) => {
        if (!abort.signal.aborted) this.#fail(error)
      })
      .finally(() => {
        if (generation !== this.#streamGeneration) return
        this.#streaming = false
        this.#streamAbort = undefined
        this.#emit()
        if (this.#disposed) return
        this.#reconnecting = true
        this.#emit()
        void this.#recoverAfterDrop(generation)
      })
  }

  /** A dropped SSE stream is the one case where the client refetches: it pulls
   *  the open session's authoritative parts, then reloads the lists, then
   *  reconnects. There is deliberately no timer-driven polling anywhere. */
  async #recoverAfterDrop(generation: number): Promise<void> {
    await Promise.all([this.#refetchOpenSession(), this.refreshSessions()])
    if (this.#disposed || generation !== this.#streamGeneration) return
    await new Promise<void>((resolve) => {
      this.#reconnectTimer = setTimeout(resolve, this.#reconnectDelayMs)
    })
    this.#reconnectTimer = undefined
    if (this.#disposed || generation !== this.#streamGeneration) return
    this.#emit()
    this.#startStream()
  }

  #handleEvent(event: WireEvent): void {
    const properties = event.properties
    let changed = false

    if (event.type === "session.status") {
      if (typeof properties.sessionID === "string" && properties.status) {
        this.#statuses = { ...this.#statuses, [properties.sessionID]: properties.status }
        changed = true
      }
    } else if (event.type === "permission.asked") {
      const request = properties as PermissionRequest
      if (request?.id) {
        this.#permissions = [...this.#permissions.filter((item) => item.id !== request.id), request]
        changed = true
      }
    } else if (event.type === "permission.replied") {
      if (typeof properties.requestID === "string") {
        const next = this.#permissions.filter((item) => item.id !== properties.requestID)
        if (next.length !== this.#permissions.length) {
          this.#permissions = next
          changed = true
        }
      }
    } else if (event.type === "question.asked") {
      const request = properties as QuestionRequest
      if (request?.id) {
        this.#questions = [...this.#questions.filter((item) => item.id !== request.id), request]
        changed = true
      }
    } else if (event.type === "question.replied" || event.type === "question.rejected") {
      if (typeof properties.requestID === "string") {
        const next = this.#questions.filter((item) => item.id !== properties.requestID)
        if (next.length !== this.#questions.length) {
          this.#questions = next
          changed = true
        }
      }
    } else if (event.type === "message.updated") {
      // Cost and model feed the session list, which is visible without an open
      // session, so these updates are not gated on `openSessionID`.
      const sessionID = properties.sessionID
      const info = properties.info
      if (typeof sessionID === "string" && info) {
        const cost = typeof info.cost === "number" ? info.cost : undefined
        const model =
          typeof info.providerID === "string" && typeof info.modelID === "string"
            ? { id: info.modelID, providerID: info.providerID }
            : undefined
        if (cost !== undefined || model) {
          this.#sessions = this.#sessions.map((session) =>
            session.id === sessionID
              ? { ...session, ...(cost !== undefined ? { cost } : {}), ...(model ? { model } : {}) }
              : session,
          )
          if (this.#sessionInfo?.id === sessionID) {
            this.#sessionInfo = {
              ...this.#sessionInfo,
              ...(cost !== undefined ? { cost } : {}),
              ...(model ? { model } : {}),
            }
          }
          changed = true
        }
        if (this.#openSessionID === sessionID) changed = this.#timeline.apply(event) || changed
      }
    } else if (this.#openSessionID) {
      const sessionID = this.#openSessionID
      if (event.type === "message.part.updated" && properties.part?.sessionID === sessionID) {
        changed = this.#timeline.apply(event)
      } else if (event.type === "message.part.delta" && properties.sessionID === sessionID) {
        changed = this.#timeline.apply(event)
      } else if (
        (event.type === "message.part.removed" || event.type === "message.removed") &&
        properties.sessionID === sessionID
      ) {
        changed = this.#timeline.apply(event)
      }
    }

    if (changed) this.#emit()
  }

  #reachable() {
    this.#error = undefined
    this.#unreachable = false
  }

  #wakeRetryAfterSeconds(): number {
    const remaining = this.#wakeCooldownUntil - this.#now()
    return remaining > 0 ? Math.ceil(remaining / 1000) : 0
  }

  #startWakeCooldown(ms: number) {
    this.#wakeCooldownUntil = this.#now() + ms
    if (this.#wakeTimer !== undefined) clearTimeout(this.#wakeTimer)
    this.#wakeTimer = setTimeout(() => {
      this.#wakeTimer = undefined
      this.#emit()
    }, ms)
  }

  /** An HTTP error or an unreadable body still proves the server is up: only a
   *  transport-level rejection means the control server is unreachable. */
  #fail(error: unknown) {
    this.#unreachable = isTransportError(error)
    this.#error = error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error)
  }

  #emit() {
    for (const listener of this.#listeners) {
      try {
        listener()
      } catch {
        // A broken UI subscriber must not stop other subscribers.
      }
    }
  }
}

export function createControlPlane(options?: ControlPlaneOptions): ControlPlane {
  return new ControlPlane(options)
}
