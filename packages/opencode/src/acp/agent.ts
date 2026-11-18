import {
  type Agent as ACPAgent,
  type AgentSideConnection,
  type AuthenticateRequest,
  type CancelNotification,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type NewSessionRequest,
  type PermissionOption,
  type PromptRequest,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type SetSessionModelRequest,
} from "@agentclientprotocol/sdk"
import type { KiloClient } from "@nocowboy/sdk/v2"
import { ACPSessionManager } from "./session"
import type { ACPConfig } from "./types"
import { log } from "./agent/log"
import { handleEvent } from "./agent/events"
import { cancel, prompt } from "./agent/prompt"
import { initialize, listSessions, loadSession, newSession } from "./agent/sessions"
import { closeSession, resumeSession, unstable_forkSession } from "./agent/sessions-lifecycle"
import { setSessionConfigOption, setSessionMode, unstable_setSessionModel } from "./agent/mode"
import type { AgentState } from "./agent/state"

export function init({ sdk: _sdk }: { sdk: KiloClient }) {
  return {
    create: (connection: AgentSideConnection, fullConfig: ACPConfig) => {
      return new Agent(connection, fullConfig)
    },
  }
}

/**
 * The ACP agent the editor talks to. It owns the connection, the session table
 * and the event subscription; every protocol method delegates to the module
 * that implements it, and they all read this same state object.
 */
export class Agent implements ACPAgent, AgentState {
  readonly connection: AgentSideConnection
  readonly config: ACPConfig
  readonly sdk: KiloClient
  readonly sessionManager: ACPSessionManager
  readonly eventAbort = new AbortController()
  private eventStarted = false
  readonly shellSnapshots = new Map<string, string>()
  readonly toolStarts = new Set<string>()
  readonly permissionQueues = new Map<string, Promise<void>>()
  readonly permissionOptions: PermissionOption[] = [
    { optionId: "once", kind: "allow_once", name: "Allow once" },
    { optionId: "always", kind: "allow_always", name: "Always allow" },
    { optionId: "reject", kind: "reject_once", name: "Reject" },
  ]

  constructor(connection: AgentSideConnection, config: ACPConfig) {
    this.connection = connection
    this.config = config
    this.sdk = config.sdk
    this.sessionManager = new ACPSessionManager(this.sdk)
    this.startEventSubscription()
  }

  private startEventSubscription() {
    if (this.eventStarted) return
    this.eventStarted = true
    this.runEventSubscription().catch((error) => {
      if (this.eventAbort.signal.aborted) return
      log.error("event subscription failed", { error })
    })
  }

  private async runEventSubscription() {
    while (true) {
      if (this.eventAbort.signal.aborted) return
      const events = await this.sdk.global.event({
        signal: this.eventAbort.signal,
      })
      for await (const event of events.stream) {
        if (this.eventAbort.signal.aborted) return
        const payload = event?.payload
        if (!payload) continue
        await handleEvent(this, payload).catch((error) => {
          log.error("failed to handle event", { error, type: payload.type })
        })
      }
    }
  }

  async initialize(params: InitializeRequest): Promise<InitializeResponse> {
    return initialize(this, params)
  }

  async authenticate(_params: AuthenticateRequest) {
    throw new Error("Authentication not implemented")
  }

  async newSession(params: NewSessionRequest) {
    return newSession(this, params)
  }

  async loadSession(params: LoadSessionRequest) {
    return loadSession(this, params)
  }

  async listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    return listSessions(this, params)
  }

  async unstable_forkSession(params: ForkSessionRequest): Promise<ForkSessionResponse> {
    return unstable_forkSession(this, params)
  }

  async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    return resumeSession(this, params)
  }

  async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    return closeSession(this, params)
  }

  async unstable_setSessionModel(params: SetSessionModelRequest) {
    return unstable_setSessionModel(this, params)
  }

  async setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse | void> {
    return setSessionMode(this, params)
  }

  async setSessionConfigOption(params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    return setSessionConfigOption(this, params)
  }

  async prompt(params: PromptRequest) {
    return prompt(this, params)
  }

  async cancel(params: CancelNotification) {
    return cancel(this, params)
  }
}

export * as ACP from "./agent"
