import { RequestError } from "@agentclientprotocol/sdk"
import { LoadAPIKeyError } from "ai"
import { ProviderID } from "@/provider/schema"
import { MessageV2 } from "@/session/message-v2"
import type { AgentState } from "./state"

/**
 * Rethrow an SDK failure: a missing API key becomes a protocol auth-required
 * error, everything else is rethrown untouched.
 */
export function rethrowAuthError(state: AgentState, e: unknown): never {
  const error = MessageV2.fromError(e, {
    providerID: ProviderID.make(state.config.defaultModel?.providerID ?? "unknown"),
  })
  if (LoadAPIKeyError.isInstance(error)) {
    throw RequestError.authRequired()
  }
  throw e
}
