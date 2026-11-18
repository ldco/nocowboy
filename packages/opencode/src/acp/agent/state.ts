import type { AgentSideConnection, PermissionOption } from "@agentclientprotocol/sdk"
import type { KiloClient } from "@nocowboy/sdk/v2"
import type { ACPSessionManager } from "../session"
import type { ACPConfig } from "../types"

/**
 * Everything the protocol handlers need from the connection and the live
 * session state. The class owns the values; the handlers receive this view
 * instead of the class, so the event stream, the prompt path and the session
 * bookkeeping stay separate modules that share one state object.
 */
export interface AgentState {
  connection: AgentSideConnection
  config: ACPConfig
  sdk: KiloClient
  sessionManager: ACPSessionManager
  eventAbort: AbortController
  shellSnapshots: Map<string, string>
  toolStarts: Set<string>
  permissionQueues: Map<string, Promise<void>>
  permissionOptions: PermissionOption[]
}
