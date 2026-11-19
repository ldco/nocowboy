/**
 * The reactive slices of a user turn: its text, attachments, inline references
 * and the meta line above the actions.
 */

import { createMemo } from "solid-js"
import type { AgentPart, FilePart, Part as PartType, TextPart, UserMessage } from "@nocowboy/sdk/v2"
import { useData } from "../../context"
import { useI18n } from "../../context/i18n"
import { attached, inline } from "../message-file"

export function createUserMessageContent(props: { message: UserMessage; parts: PartType[] }) {
  const data = useData()
  const i18n = useI18n()

  const textPart = createMemo(
    () => props.parts?.find((p) => p.type === "text" && !(p as TextPart).synthetic) as TextPart | undefined,
  )
  const text = createMemo(() => textPart()?.text || "")
  const files = createMemo(() => (props.parts?.filter((p) => p.type === "file") as FilePart[]) ?? [])
  const attachments = createMemo(() => files().filter(attached))
  const inlineFiles = createMemo(() => files().filter(inline))
  const agents = createMemo(() => (props.parts?.filter((p) => p.type === "agent") as AgentPart[]) ?? [])

  const model = createMemo(() => {
    const providerID = props.message.model?.providerID
    const modelID = props.message.model?.modelID
    if (!providerID || !modelID) return ""
    const match = data.store.provider?.all?.find((p) => p.id === providerID)
    return match?.models?.[modelID]?.name ?? modelID
  })

  const stamp = createMemo(() => {
    const created = props.message.time?.created
    if (typeof created !== "number") return ""
    return new Intl.DateTimeFormat(i18n.locale(), { timeStyle: "short" }).format(created)
  })

  const metaHead = createMemo(() => {
    const agent = props.message.agent
    const items = [agent ? agent[0]?.toUpperCase() + agent.slice(1) : "", model()]
    return items.filter((x) => !!x).join("\u00A0\u00B7\u00A0")
  })

  return { text, attachments, inlineFiles, agents, metaHead, metaTail: stamp }
}
