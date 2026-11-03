/**
 * Default-agent selector for the Settings tab.
 *
 * The user picks a role, not an internal identifier. The option title is the
 * agent's display name, and the description explains what that role does.
 * Only primary agents are eligible: `default_agent` must be able to start a
 * session (Config.Info makes the same guarantee).
 */
import { createMemo } from "solid-js"
import { reconcile } from "solid-js/store"
import { useDialog } from "@tui/ui/dialog"
import { DialogSelect } from "@tui/ui/dialog-select"
import { useSync } from "@tui/context/sync"
import { useSDK } from "@tui/context/sdk"
import { useProject } from "@tui/context/project"
import { useToast } from "@tui/ui/toast"
import { t } from "@tui/context/i18n"
import type { I18n } from "@tui/context/i18n-catalog"

type AgentChoice = { name: string } | { clear: true }

const ROLE_KEYS: Record<string, I18n.Key> = {
  auto: "agent.role.auto",
  worker: "agent.role.worker",
  planner: "agent.role.planner",
  architect: "agent.role.architect",
  reviewer: "agent.role.reviewer",
  nocowboy: "agent.role.nocowboy",
  title: "agent.role.title",
  summary: "agent.role.summary",
  compaction: "agent.role.compaction",
}

function roleDescription(agent: { name: string; description?: string }): string {
  const key = ROLE_KEYS[agent.name]
  if (key) return t(key)
  return agent.description ?? ""
}

export function DialogSettingsAgent() {
  const dialog = useDialog()
  const sync = useSync()
  const sdk = useSDK()
  const project = useProject()
  const toast = useToast()
  dialog.setSize("large")

  const config = () => (sync.data.config ?? {}) as Record<string, unknown>
  const current = createMemo(() => {
    const value = config().default_agent
    return typeof value === "string" && value.trim() ? value.trim() : undefined
  })

  const agents = createMemo(() =>
    ((sync.data.agent ?? []) as Array<{
      name: string
      displayName?: string
      description?: string
      mode?: string
      hidden?: boolean
    }>).filter((agent) => !agent.hidden && (agent.mode === "primary" || agent.mode === undefined || agent.mode === "all")),
  )

  const options = createMemo(() => {
    const list: Array<{
      value: AgentChoice
      title: string
      description?: string
      category?: string
    }> = [
      {
        value: { clear: true },
        title: t("agent.automaticOption"),
        description: t("agent.automaticOptionDesc"),
        category: t("common.default"),
      },
    ]
    for (const agent of agents()) {
      list.push({
        value: { name: agent.name },
        title: agent.displayName ?? agent.name,
        description: roleDescription(agent),
        category: t("common.agent"),
      })
    }
    return list
  })

  async function persist(name: string | null) {
    const directory = project.instance.directory() ?? ""
    const response = (await sdk.client.config.update({
      directory,
      config: { default_agent: name } as Record<string, unknown>,
    })) as { error?: string | { data?: { message?: string } } }
    if (response.error) {
      const message =
        typeof response.error === "string"
          ? response.error
          : (response.error.data?.message ?? t("common.failed"))
      toast.show({ message, variant: "error" })
      return
    }
    const [configResponse, globalResponse] = await Promise.all([
      sdk.client.config.get({}),
      sdk.client.global.config.get({}),
    ])
    if (configResponse.data) sync.set("config", reconcile(configResponse.data))
    if (globalResponse.data) sync.set("globalConfig", reconcile(globalResponse.data))
    toast.show({ message: t("settings.saved"), variant: "success" })
    dialog.clear()
  }

  return (
    <DialogSelect<AgentChoice>
      title={t("agent.selectDefault")}
      options={options()}
      current={current() ? { name: current()! } : undefined}
      onSelect={(option: { value: AgentChoice }) => {
        void persist("clear" in option.value ? null : option.value.name)
      }}
    />
  )
}
