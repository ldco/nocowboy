import type { AssistantMessage, Message, Provider } from "@nocowboy/sdk/v2"
import type { TuiPlugin, TuiPluginApi } from "@nocowboy/plugin/tui"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import { createMemo, createResource, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useSync } from "@tui/context/sync"
import { useLocal } from "@tui/context/local"
import {
  balanceAmount,
  balanceColorOf,
  clearBalanceCache,
  fetchBalance,
  findBalanceDescriptor,
  findBalanceProvider,
  getPeakPricing,
} from "@/nocowboy/provider-balance"
import type { ColorInput } from "@opentui/core"
import { appendFileSync } from "node:fs"
import { t } from "@tui/context/i18n"
import { useBindings } from "@tui/keymap"
import { icons } from "@/nocowboy/icons"
import { profileLabel, resolveContextProfile, type ContextProfile } from "@/nocowboy/session/context-profile"
import { BalanceDialog } from "./balance-dialog"

const BLOG = "/tmp/nocowboy-balance.log"

const id = "internal:sidebar-context"

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
})

export type ContextSectionTheme = {
  text: ColorInput
  textMuted: ColorInput
  success: ColorInput
  warning: ColorInput
  error: ColorInput
}

export type ContextSectionBalance = {
  label: string
  amount: string
  amountFg: ColorInput
  peak?: { label: string; isPeak: boolean }
}

export type ContextSectionContext = {
  header: string
  tokens: string
  percent: string
}

/**
 * Presentational Info-tab section: financial balance and context-window usage.
 *
 * These are two different datapoints, so the outer box carries a flex gap and
 * each half is its own box. Without that, the context header sits flush against
 * the balance row (the "no breathing room" Info-tab bug).
 */
export function ContextSectionView(props: {
  balance: ContextSectionBalance | null
  context: ContextSectionContext
  theme: ContextSectionTheme
  onRefresh?: () => void
  /** Open the full provider-balance dashboard. */
  onOpen?: () => void
}): JSX.Element {
  return (
    <box gap={1}>
      <Show when={props.balance}>
        {(balance) => (
          <box>
            <text fg={props.theme.text} onMouseDown={props.onOpen}>
              <b>{balance().label}</b> <span style={{ fg: props.theme.textMuted }}>{icons.pointer}</span>
            </text>
            <box flexDirection="row" gap={1}>
              <text fg={balance().amountFg} onMouseDown={props.onOpen}>
                {balance().amount}
              </text>
              <Show when={balance().peak}>
                <text fg={balance().peak!.isPeak ? props.theme.warning : props.theme.success}>
                  ({balance().peak!.label})
                </text>
              </Show>
              <text fg={props.theme.textMuted} onMouseDown={props.onRefresh}>
                ⟳
              </text>
            </box>
          </box>
        )}
      </Show>
      <box>
        <text fg={props.theme.text}>
          <b>{props.context.header}</b>
        </text>
        <text fg={props.theme.textMuted}>{props.context.tokens}</text>
        <text fg={props.theme.textMuted}>{props.context.percent}</text>
      </box>
    </box>
  )
}

function View(props: { api: TuiPluginApi; session_id: string }) {
  const theme = () => props.api.theme.current
  const sync = useSync()
  const local = useLocal()
  const msg = createMemo(() => props.api.state.session.messages(props.session_id))

  const providerInfo = createMemo(() => {
    const cur = local.model.current()
    if (!cur) return null
    const found = findBalanceProvider(sync.data.provider as Provider[], cur.providerID, cur.modelID)
    if (!found) return null
    appendFileSync(BLOG, `${new Date().toISOString()} PROVIDER matched=${found.providerID} name=${found.name} baseURL=${found.baseURL ?? "none"}\n`)
    return found
  })

  const [balance, { refetch }] = createResource(
    () => {
      const info = providerInfo()
      if (!info) return null
      return { key: info.apiKey, version: msg().length, pid: info.providerID, baseURL: info.baseURL }
    },
    (input) => fetchBalance(input.pid, input.key, input.baseURL),
  )

  const state = createMemo(() => {
    const last = msg().findLast((item: Message): item is AssistantMessage => item.role === "assistant" && (item as AssistantMessage).tokens?.output > 0)
    if (!last) {
      return { tokens: 0, percent: null }
    }
    const tokens =
      last.tokens.input + last.tokens.output + last.tokens.reasoning + last.tokens.cache.read + last.tokens.cache.write
    const model = (props.api.state.provider as Provider[]).find((item) => item.id === last.providerID)?.models[last.modelID]
    return {
      tokens,
      percent: model?.limit.context ? Math.round((tokens / model.limit.context) * 100) : null,
    }
  })

  // Active context profile — resolved from the config + the current model window
  // (pure, turn-independent), shown next to the window usage below.
  const activeProfile = createMemo<ContextProfile | null>(() => {
    const cur = local.model.current()
    if (!cur) return null
    const model = (props.api.state.provider as Provider[]).find((item) => item.id === cur.providerID)?.models[cur.modelID]
    const context = model?.limit.context ?? 0
    if (!context) return null
    const cfg = sync.data.config as { context_profile?: ContextProfile; budget?: { max_tokens?: number } }
    return resolveContextProfile({
      requested: cfg?.context_profile,
      modelContext: context,
      budgetMaxTokens: cfg?.budget?.max_tokens,
    }).profile
  })

  const contextHeader = createMemo(() => {
    const profile = activeProfile()
    return profile ? `${t("sidebar.context")} · ${profileLabel(profile)}` : t("sidebar.context")
  })

  const balanceFg = createMemo(() => {
    const color = balanceColorOf(balance())
    return color ? theme()[color] : theme().textMuted
  })

  const balanceLabel = createMemo(() => {
    const info = providerInfo()
    if (!info) return "Balance"
    const desc = findBalanceDescriptor(info.providerID, info.providerID)
    return `Balance (${desc?.label ?? info.name})`
  })

  // Peak info — пересчитывается каждую минуту (createMemo не работает, т.к. new Date() не реактивен)
  const [peakClock, setPeakClock] = createSignal(Date.now())
  onMount(() => {
    const interval = setInterval(() => setPeakClock(Date.now()), 60_000)
    onCleanup(() => clearInterval(interval))
  })
  const peakInfo = createMemo(() => {
    const info = providerInfo()
    if (!info) return null
    if (info.providerID !== "deepseek" && !info.name.toLowerCase().includes("deepseek")) return null
    peakClock() // depends on clock signal to re-evaluate
    return getPeakPricing()
  })

  const refresh = () => {
    clearBalanceCache()
    refetch()
  }

  const openBalances = () => {
    props.api.ui.dialog.replace(() => <BalanceDialog />)
    props.api.ui.dialog.setSize("large")
  }

  // The Info tab is the only place this component is mounted, so Enter opens the
  // dashboard while the balance line is the active sidebar content. The prompt
  // editor owns Enter whenever it is focused, so typing is never intercepted.
  // A dialog also owns Enter: without the `open` gate this binding fired while
  // the escalation list was up (it has no editor, so the editor check passed)
  // and replaced that dialog with the balance dashboard.
  useBindings(() => ({
    enabled: () => props.api.renderer.currentFocusedEditor === null && !props.api.ui.dialog.open,
    bindings: [{ key: "return", desc: t("balance.title"), group: "Sidebar", cmd: openBalances }],
  }))

  return (
    <ContextSectionView
      balance={
        providerInfo()
          ? {
              label: balanceLabel(),
              amount: balanceAmount(balance()) === undefined ? "—" : money.format(balanceAmount(balance())!),
              amountFg: balanceFg(),
              peak: peakInfo() ? { label: peakInfo()!.label, isPeak: peakInfo()!.isPeak } : undefined,
            }
          : null
      }
      context={{
        header: contextHeader(),
        tokens: t("sidebar.context.tokens", { tokens: state().tokens.toLocaleString() }),
        percent: t("sidebar.context.used", { percent: state().percent ?? 0 }),
      }}
      theme={theme()}
      onRefresh={refresh}
      onOpen={openBalances}
    />
  )
}

const tui: TuiPlugin = async (api) => {
  const showBalances = () => {
    api.ui.dialog.replace(() => <BalanceDialog />)
    api.ui.dialog.setSize("large")
  }

  api.keymap.registerLayer({
    commands: [
      {
        name: "balance.dashboard",
        title: "Provider balances",
        category: "System",
        namespace: "palette",
        run: showBalances,
      },
    ],
    bindings: api.tuiConfig.keybinds.gather("balance.dashboard", ["balance.dashboard"]),
  })

  api.slots.register({
    order: 100,
    slots: {
      sidebar_content(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: InternalTuiPlugin = {
  id,
  tui,
}

export default plugin
