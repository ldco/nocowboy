/**
 * Model selector for the Settings tab.
 *
 * Settings must never ask the user to type an internal `provider/model`
 * identifier. This dialog lists only models exposed by the configured
 * providers, shows the useful metadata (provider, context window, price),
 * and writes the selection through the one model write path, which always
 * targets the global config. The technical identifier stays secondary.
 */
import { createMemo, createResource } from "solid-js"
import { reconcile } from "solid-js/store"
import { useDialog } from "@tui/ui/dialog"
import { DialogSelect } from "@tui/ui/dialog-select"
import { useSync } from "@tui/context/sync"
import { useSDK } from "@tui/context/sdk"
import { useToast } from "@tui/ui/toast"
import { t } from "@tui/context/i18n"
import { fmtContext, fmtPrice } from "@/nocowboy/components/model-info-panel-utils"
import {
  saveSettingsModel,
  settingsModelTargetValue,
  type SettingsModelTarget,
} from "@/nocowboy/cli/cmd/tui/component/settings-config-model"
import { NoCowboyModelWrite } from "@/nocowboy/config/model-write"

type ModelChoice = { providerID: string; modelID: string } | { clear: true }

function isClear(value: ModelChoice): value is { clear: true } {
  return "clear" in value
}

function parseModel(value: string): { providerID: string; modelID: string } | undefined {
  const index = value.indexOf("/")
  if (index <= 0 || index === value.length - 1) return undefined
  return { providerID: value.slice(0, index), modelID: value.slice(index + 1) }
}

export function DialogSettingsModel(props: { target: SettingsModelTarget; agentLabel?: string }) {
  const dialog = useDialog()
  const sync = useSync()
  const sdk = useSDK()
  const toast = useToast()
  const client = () => sdk.client as unknown as NoCowboyModelWrite.Client
  const [targetFile] = createResource(() => NoCowboyModelWrite.target(client()))

  dialog.setSize("xlarge")

  const config = () => (sync.data.config ?? {}) as Record<string, unknown>
  const currentValue = createMemo(() => settingsModelTargetValue(config(), props.target))
  const current = createMemo(() => {
    const value = currentValue()
    return value ? parseModel(value) : undefined
  })

  const title = createMemo(() => {
    if (props.target.kind === "default") return t("model.selectDefault")
    if (props.target.kind === "small") return t("model.selectSmall")
    return t("model.selectForAgent", { agent: props.agentLabel ?? props.target.agent })
  })

  const titleWithTarget = () => {
    const file = targetFile()
    if (!file) return title()
    return title() + " · " + t("model.writesTo", { path: file })
  }

  const clearOption = createMemo(() => {
    const isAgent = props.target.kind === "agent"
    return [
      {
        value: { clear: true as const },
        title: isAgent
          ? t("model.inheritDefaultOption")
          : props.target.kind === "small"
            ? t("model.automaticOption")
            : t("settings.automaticFirst"),
        description: isAgent
          ? t("model.inheritDefaultOptionDesc")
          : props.target.kind === "small"
            ? t("model.automaticOptionDesc")
            : t("settings.defaultModelDesc"),
        category: t("common.default"),
      },
    ]
  })

  const connectedProviders = createMemo(
    () =>
      ([...(sync.data.provider ?? [])] as Array<{
        id: string
        name: string
        models: Record<string, any>
      }>).filter((provider) => provider.models && Object.keys(provider.models).length > 0),
  )

  const options = createMemo(() => {
    const providers = connectedProviders()
    if (providers.length === 0) {
      return [
        {
          value: { clear: true as const },
          title: t("model.connectProvider"),
          description: t("model.noProvidersDesc"),
          category: t("model.noProviders"),
          onSelect: () => {
            void import("./dialog-provider").then(({ DialogProvider }) =>
              dialog.replace(() => <DialogProvider />),
            )
          },
        },
      ]
    }

    return [
      ...clearOption(),
      ...providers.flatMap((provider) =>
        Object.entries(provider.models)
          .filter(([, model]) => model.status !== "deprecated")
          .map(([modelID, model]) => {
            const context = model.limit?.context ? `${t("model.contextLabel")} ${fmtContext(model.limit.context)}` : undefined
            const price = model.cost ? `${t("model.costLabel")} ${fmtPrice(model.cost.input)}` : undefined
            const meta = [provider.name, context, price].filter(Boolean).join(" · ")
            return {
              value: { providerID: provider.id, modelID },
              title: model.name ?? modelID,
              description: `${meta} · ${provider.id}/${modelID}`,
              category: provider.name,
            }
          }),
      ),
    ]
  })

  async function persist(model: string | null) {
    try {
      await saveSettingsModel({ client: client(), target: props.target, value: model })
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t("common.failed")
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
    <DialogSelect<ModelChoice>
      title={titleWithTarget()}
      options={options()}
      current={current()}
      onSelect={(option: { value: ModelChoice }) => {
        // The empty state's only option opens the provider dialog; the option
        // handler already did that, so do not also clear the setting.
        if (connectedProviders().length === 0) return
        if (isClear(option.value)) {
          void persist(null)
          return
        }
        void persist(`${option.value.providerID}/${option.value.modelID}`)
      }}
    />
  )
}
