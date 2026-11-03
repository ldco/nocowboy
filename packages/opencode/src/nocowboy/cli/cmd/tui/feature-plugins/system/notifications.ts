import type { Event } from "@nocowboy/sdk/v2"
import type {
  TuiAttentionSoundName,
  TuiAttentionUrgency,
  TuiPlugin,
  TuiPluginApi,
} from "@nocowboy/plugin/tui"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import { t } from "@tui/context/i18n"

const id = "internal:notifications"

type SessionError = Extract<Event, { type: "session.error" }>["properties"]["error"]

function notify(
  api: TuiPluginApi,
  sessionID: string | undefined,
  message: string,
  sound: TuiAttentionSoundName,
  desktop: { icon: string; urgency?: TuiAttentionUrgency },
) {
  const session = sessionID ? api.state.session.get(sessionID) : undefined
  const isSubagent = session?.parentID !== undefined
  void api.attention.notify({
    title: session?.title,
    message,
    notification: isSubagent ? false : { when: "blurred" },
    sound: { name: sound, when: "always" },
    icon: desktop.icon,
    urgency: desktop.urgency,
  })
}

function sessionErrorMessage(error: SessionError) {
  if (error?.name === "MessageAbortedError") return t("notification.sessionAborted")
  const data = error?.data
  if (data && typeof data === "object" && "message" in data && data.message === "SSE read timed out") {
    return t("notification.modelStopped")
  }
  return t("notification.sessionError")
}

const tui: TuiPlugin = async (api) => {
  const active = new Set<string>()
  const errored = new Set<string>()
  const questions = new Set<string>()
  const permissions = new Set<string>()

  api.event.on("question.asked", (event) => {
    if (questions.has(event.properties.id)) return
    questions.add(event.properties.id)
    notify(api, event.properties.sessionID, t("notification.question"), "question", { icon: "dialog-question" })
  })

  api.event.on("question.replied", (event) => {
    questions.delete(event.properties.requestID)
  })

  api.event.on("question.rejected", (event) => {
    questions.delete(event.properties.requestID)
  })

  api.event.on("permission.asked", (event) => {
    if (permissions.has(event.properties.id)) return
    permissions.add(event.properties.id)
    notify(api, event.properties.sessionID, t("notification.permissionRequired"), "permission", {
      icon: "dialog-password",
      urgency: "critical",
    })
  })

  api.event.on("permission.replied", (event) => {
    permissions.delete(event.properties.requestID)
  })

  api.event.on("session.status", (event) => {
    const sessionID = event.properties.sessionID
    if (event.properties.status.type !== "busy" && event.properties.status.type !== "retry") return
    active.add(sessionID)
    errored.delete(sessionID)
  })

  api.event.on("session.turn.close", (event) => {
    const sessionID = event.properties.sessionID
    if (!active.delete(sessionID)) return
    if (errored.delete(sessionID)) return
    if (event.properties.reason !== "completed") return
    const session = api.state.session.get(sessionID)
    notify(api, sessionID, t("notification.done"), session?.parentID ? "subagent_done" : "done", {
      icon: "dialog-information",
    })
  })

  api.event.on("session.error", (event) => {
    const sessionID = event.properties.sessionID
    if (!sessionID) return
    if (!active.has(sessionID)) return
    errored.add(sessionID)
    if (event.properties.error?.name === "MessageAbortedError") return
    notify(api, sessionID, sessionErrorMessage(event.properties.error), "error", {
      icon: "dialog-error",
      urgency: "critical",
    })
  })
}

const plugin: InternalTuiPlugin = {
  id,
  tui,
}

export default plugin
