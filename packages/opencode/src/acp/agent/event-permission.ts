import { Filesystem } from "@/util/filesystem"
import { log } from "./log"
import { getNewContent } from "./patch"
import type { AgentState } from "./state"
import { toLocations, toToolKind } from "./tools"
import type { AgentEvent } from "./types"

type PermissionAsked = Extract<AgentEvent, { type: "permission.asked" }>["properties"]

/**
 * Ask the editor once per permission request. Requests for the same session are
 * serialized: the editor shows one dialog at a time, and a queued answer must
 * not arrive before the dialog that produced it.
 */
export async function handlePermissionAsked(state: AgentState, permission: PermissionAsked) {
  const session = state.sessionManager.tryGet(permission.sessionID)
  if (!session) return

  const prev = state.permissionQueues.get(permission.sessionID) ?? Promise.resolve()
  const next = prev
    .then(async () => {
      const directory = session.cwd

      const res = await state.connection
        .requestPermission({
          sessionId: permission.sessionID,
          toolCall: {
            toolCallId: permission.tool?.callID ?? permission.id,
            status: "pending",
            title: permission.permission,
            rawInput: permission.metadata,
            kind: toToolKind(permission.permission),
            locations: toLocations(permission.permission, permission.metadata),
          },
          options: state.permissionOptions,
        })
        .catch(async (error) => {
          log.error("failed to request permission from ACP", {
            error,
            permissionID: permission.id,
            sessionID: permission.sessionID,
          })
          await state.sdk.permission.reply({
            requestID: permission.id,
            reply: "reject",
            directory,
          })
          return undefined
        })

      if (!res) return
      if (res.outcome.outcome !== "selected") {
        await state.sdk.permission.reply({
          requestID: permission.id,
          reply: "reject",
          directory,
        })
        return
      }

      if (res.outcome.optionId !== "reject" && permission.permission == "edit") {
        const metadata = permission.metadata || {}
        const filepath = typeof metadata["filepath"] === "string" ? metadata["filepath"] : ""
        const diff = typeof metadata["diff"] === "string" ? metadata["diff"] : ""
        const content = (await Filesystem.exists(filepath)) ? await Filesystem.readText(filepath) : ""
        const newContent = getNewContent(content, diff)

        if (newContent) {
          void state.connection.writeTextFile({
            sessionId: session.id,
            path: filepath,
            content: newContent,
          })
        }
      }

      await state.sdk.permission.reply({
        requestID: permission.id,
        reply: res.outcome.optionId as "once" | "always" | "reject",
        directory,
      })
    })
    .catch((error) => {
      log.error("failed to handle permission", { error, permissionID: permission.id })
    })
    .finally(() => {
      if (state.permissionQueues.get(permission.sessionID) === next) {
        state.permissionQueues.delete(permission.sessionID)
      }
    })
  state.permissionQueues.set(permission.sessionID, next)
}
