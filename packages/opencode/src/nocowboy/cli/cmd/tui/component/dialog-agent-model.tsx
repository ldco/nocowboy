import { createMemo, createResource } from "solid-js"
import { useLocal } from "@tui/context/local"
import { useSync } from "@tui/context/sync"
import { useSDK } from "@tui/context/sdk"
import { DialogSelect } from "@tui/ui/dialog-select"
import { useDialog } from "@tui/ui/dialog"
import { useToast } from "@tui/ui/toast"
import { t } from "@tui/context/i18n"
import {
  agentModelPatch,
  currentAgentModel,
  isCurrentAgentModel,
  listAssignableAgents,
  listAssignableModels,
  type AgentLike,
  type ProviderLike,
} from "@/nocowboy/components/agent-model-dialog-state"
import { icons } from "@/nocowboy/icons"
import { NoCowboyModelWrite } from "@/nocowboy/config/model-write"

export function DialogAgentModel() {
  const local = useLocal()
  const sync = useSync()
  const sdk = useSDK()
  const dialog = useDialog()
  const toast = useToast()
  const client = () => sdk.client as unknown as NoCowboyModelWrite.Client
  const [targetFile] = createResource(() => NoCowboyModelWrite.target(client()))
  dialog.setSize("xlarge")

  const allModels = createMemo(() => listAssignableModels((sync.data.provider ?? []) as unknown as ProviderLike[]))

  const agents = createMemo(() => listAssignableAgents((local.agent.list() ?? []) as unknown as AgentLike[]))

  const options = createMemo(() => {
    const models = allModels()
    const result: any[] = []

    for (const agent of agents()) {
      const name = agent.displayName ?? agent.name
      const cur = currentAgentModel(agent)
      const current = cur ? `${cur.modelID} (${cur.providerID})` : t("model.agentNotConfigured")

      result.push({
        title: `${icons.settings} ${name}  —  ${current}`,
        value: { agentName: agent.name, kind: "header" },
        disabled: true,
      })

      for (const model of models) {
        const isCurrent = isCurrentAgentModel(agent, model)
        result.push({
          value: { agentName: agent.name, providerID: model.providerID, modelID: model.modelID },
          title: isCurrent ? `${icons.check} ${model.label}` : model.label,
          description: t("model.agentAssignHint", { agent: name }),
          onSelect: async () => {
            const response = await NoCowboyModelWrite.write(client(), { scope: "global" }, {
              set: agentModelPatch(agent.name, { providerID: model.providerID, modelID: model.modelID }),
            })
            if (response.error) {
              toast.show({ message: t("model.agentAssignFailed", { agent: name }), variant: "error" })
              return
            }
            // Re-fetch agents so the highlighted current model updates live.
            await sync.refreshAgents()
            toast.show({
              message: t("model.agentAssigned", { agent: name, model: model.modelID }),
              variant: "success",
            })
            dialog.clear()
          },
        })
      }
    }
    return result
  })

  const title = () => {
    const file = targetFile()
    if (!file) return t("model.agentTitle")
    return t("model.agentTitle") + " · " + t("model.writesTo", { path: file })
  }

  return <DialogSelect title={title()} options={options()} />
}
