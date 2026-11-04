import type { Provider } from "@nocowboy/sdk/v2"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { useTerminalDimensions } from "@opentui/solid"
import { TextAttributes } from "@opentui/core"
import { useSync } from "@tui/context/sync"
import { useTheme } from "@tui/context/theme"
import { useDialog } from "@tui/ui/dialog"
import { useBindings } from "@tui/keymap"
import { t } from "@tui/context/i18n"
import { icons } from "@/nocowboy/icons"
import { DialogProvider } from "@/nocowboy/cli/cmd/tui/component/dialog-provider"
import {
  balanceErrorText,
  fetchBalanceDetails,
  formatMoney,
  getBalanceColor,
  getPeakPricing,
  type BalanceDetails,
  type BalanceThresholds,
} from "@/nocowboy/provider-balance"
import {
  buildProviderPlan,
  dashboardColor,
  dashboardStatus,
  formatAgo,
  spendSeries,
  summarize,
  type DashboardEntry,
} from "@/nocowboy/provider-balance-dashboard"
import {
  emptyHistory,
  historicalDailyBurn,
  historyDay,
  historyPoints,
  readHistoryStore,
  recordHistoryBatch,
  type BalanceHistoryStore,
  type HistorySnapshot,
} from "@/nocowboy/provider-balance-history"

type BalanceConfig = {
  balance?: {
    auto_refresh?: boolean
    refresh_minutes?: number
    warning_usd?: number
    error_usd?: number
    hidden_providers?: string
  }
}

type Fetched = Record<string, { balance: BalanceDetails; updatedAt: number }>

function statusIcon(entry: DashboardEntry): string {
  switch (dashboardStatus(entry)) {
    case "ok":
      return icons.check
    case "error":
      return icons.xmark
    case "disconnected":
      return icons.disconnected
    case "unsupported":
      return icons.warning
    default:
      return "…"
  }
}

/** 3–12 `#` characters scaled to the series maximum. */
function bar(value: number, max: number): string {
  if (max <= 0 || value <= 0) return ""
  const width = Math.max(1, Math.round((value / max) * 12))
  return "█".repeat(width)
}

function dayLabel(day: string): string {
  const [, month, date] = day.split("-")
  return `${date}.${month}`
}

export function BalanceDialog() {
  const { theme } = useTheme()
  const sync = useSync()
  const dialog = useDialog()
  const dimensions = useTerminalDimensions()

  const [fetched, setFetched] = createSignal<Fetched>({})
  const [pending, setPending] = createSignal<Record<string, boolean>>({})
  const [loading, setLoading] = createSignal(false)
  const [selected, setSelected] = createSignal(0)
  const [expanded, setExpanded] = createSignal<string | null>(null)
  const [history, setHistory] = createSignal<BalanceHistoryStore>(emptyHistory())
  const [clock, setClock] = createSignal(Date.now())
  let refreshing = false

  const config = createMemo<BalanceConfig>(() => (sync.data.config ?? {}) as BalanceConfig)
  const thresholds = createMemo<BalanceThresholds>(() => ({
    warning: config().balance?.warning_usd ?? 10,
    error: config().balance?.error_usd ?? 3,
  }))

  const plan = createMemo(() =>
    buildProviderPlan({
      configured: sync.data.provider as Provider[],
      connected: sync.data.provider_next?.connected ?? [],
      catalog: sync.data.provider_next?.all ?? [],
      hidden: (config().balance?.hidden_providers ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    }),
  )

  const entries = createMemo<DashboardEntry[]>(() =>
    plan().map((provider) => ({
      ...provider,
      ...(fetched()[provider.id] ?? {}),
      loading: pending()[provider.id] === true,
    })),
  )

  const selectedEntry = createMemo(() => entries()[selected()])

  const totals = createMemo(() => {
    const ids = entries()
      .filter((entry) => entry.connected && entry.supported)
      .map((entry) => entry.id)
    return summarize(entries(), historicalDailyBurn(history(), ids))
  })

  const maxHeight = createMemo(() => Math.max(8, Math.floor(dimensions().height / 2) - 6))

  async function refresh() {
    if (refreshing) return
    const targets = plan().filter((provider) => provider.connected && provider.supported && provider.apiKey)
    if (targets.length === 0) {
      setLoading(false)
      return
    }
    refreshing = true
    setLoading(true)
    setPending(Object.fromEntries(targets.map((provider) => [provider.id, true])))

    const now = Date.now()
    const results = await Promise.all(
      targets.map(async (provider) => {
        try {
          const balance = await fetchBalanceDetails(provider.adapterID ?? provider.id, provider.apiKey!, provider.baseURL, {
            withStats: true,
            currency: provider.currency,
          })
          return [provider.id, balance] as const
        } catch (error: any) {
          return [
            provider.id,
            { status: "unknown", reason: error?.message ?? "network", code: "network" } as BalanceDetails,
          ] as const
        }
      }),
    )

    const next: Fetched = { ...fetched() }
    const snapshots: HistorySnapshot[] = []
    for (const [id, balance] of results) {
      next[id] = { balance, updatedAt: now }
      if (balance.status !== "ok") continue
      snapshots.push({
        providerID: id,
        point: {
          day: historyDay(new Date(now)),
          amount: balance.amount,
          currency: balance.currency,
          spent: balance.stats?.totalSpent,
        },
      })
    }
    setFetched(next)
    setPending({})
    setLoading(false)
    refreshing = false
    // The batch merge runs under a file lock, so a second window refreshing at
    // the same time cannot drop this window's provider snapshots.
    const store =
      snapshots.length > 0
        ? await recordHistoryBatch(snapshots).catch(() => history())
        : await readHistoryStore().catch(() => history())
    setHistory(store)
  }

  function move(direction: number) {
    const list = entries()
    if (list.length === 0) return
    const next = (selected() + direction + list.length) % list.length
    setSelected(next)
  }

  function toggleDetails() {
    const entry = selectedEntry()
    if (!entry) return
    setExpanded((current) => (current === entry.id ? null : entry.id))
  }

  const openSettings = () => dialog.replace(() => <DialogProvider />)

  useBindings(() => ({
    enabled: true,
    bindings: [
      { key: "up", desc: "Предыдущий провайдер", group: "Balance", cmd: () => move(-1) },
      { key: "down", desc: "Следующий провайдер", group: "Balance", cmd: () => move(1) },
      { key: "return", desc: t("balance.details"), group: "Balance", cmd: toggleDetails },
      { key: "r", desc: t("balance.reload"), group: "Balance", cmd: () => void refresh() },
      { key: "c", desc: t("balance.settings"), group: "Balance", cmd: openSettings },
    ],
  }))

  onMount(() => {
    void refresh()
    const ticker = setInterval(() => setClock(Date.now()), 30_000)
    onCleanup(() => clearInterval(ticker))
  })

  // Sync data can arrive after the dialog mounts (especially when it is opened
  // from a cold cache). Kick off the first fetch when providers appear.
  createEffect(
    on(
      () => plan().filter((provider) => provider.connected && provider.supported).length,
      (count) => {
        if (count === 0) return
        if (Object.keys(fetched()).length > 0) return
        void refresh()
      },
      { defer: true },
    ),
  )

  // Auto-refresh runs only while the dialog is mounted, so closing it stops the
  // polling without leaving a background timer behind.
  onMount(() => {
    const minutes = Math.max(1, config().balance?.refresh_minutes ?? 5)
    const interval = setInterval(
      () => {
        if (config().balance?.auto_refresh === false) return
        void refresh()
      },
      minutes * 60_000,
    )
    onCleanup(() => clearInterval(interval))
  })

  const historyView = createMemo(() => {
    const entry = selectedEntry()
    if (!entry) return null
    const points = historyPoints(history(), entry.id, 7)
    const spends = spendSeries(points)
    if (spends.length >= 2) {
      return {
        title: t("balance.history"),
        format: (value: number) => formatMoney(value),
        points: spends.map((point) => ({ day: point.day, value: point.spend })),
      }
    }
    if (points.length >= 2) {
      return {
        title: t("balance.historyBalance"),
        format: (value: number) => formatMoney(value, points.at(-1)?.currency ?? "USD"),
        points: points.map((point) => ({ day: point.day, value: point.amount })),
      }
    }
    return null
  })

  function amountText(entry: DashboardEntry): string {
    const status = dashboardStatus(entry)
    if (status === "disconnected") return t("balance.notConnected")
    if (status === "unsupported") return t("balance.unsupported")
    if (!entry.balance) return status === "loading" ? t("balance.loading") : "—"
    if (entry.balance.status === "unknown") return balanceErrorText(entry.balance)
    return formatMoney(entry.balance.amount, entry.balance.currency)
  }

  function detailText(entry: DashboardEntry): string {
    const status = dashboardStatus(entry)
    if (status === "disconnected") return entry.supported ? t("balance.notConnected") : t("balance.unsupported")
    if (status === "unsupported") return t("balance.unsupported")
    if (status === "loading") return t("balance.loading")
    if (!entry.balance || entry.balance.status === "unknown") {
      return `${balanceErrorText(entry.balance)} · [r] ${t("balance.reload")}`
    }
    const parts: string[] = []
    if (entry.id.toLowerCase() === "deepseek") {
      const peak = getPeakPricing()
      parts.push(peak.isPeak ? t("balance.tierPeak") : t("balance.tierNormal"))
    }
    parts.push(t("balance.updated", { ago: formatAgo(entry.updatedAt, clock()) }))
    return parts.join(" · ")
  }

  function statLines(entry: DashboardEntry): string[] {
    if (entry.balance?.status !== "ok") return []
    const stats = entry.balance.stats
    if (!stats) return [t("balance.noStats")]
    const lines: string[] = []
    if (typeof stats.totalSpent === "number") {
      lines.push(t("balance.totalSpent", { amount: formatMoney(stats.totalSpent, entry.balance.currency) }))
    }
    if (typeof stats.dailySpend === "number") {
      lines.push(`${t("balance.spentToday")}: ${formatMoney(stats.dailySpend, entry.balance.currency)}`)
    }
    if (typeof stats.weeklySpend === "number") {
      lines.push(`${t("balance.spentWeek")}: ${formatMoney(stats.weeklySpend, entry.balance.currency)}`)
    }
    if (typeof stats.monthlySpend === "number") {
      lines.push(`${t("balance.spentMonth")}: ${formatMoney(stats.monthlySpend, entry.balance.currency)}`)
    }
    if (typeof stats.granted === "number") {
      lines.push(t("balance.granted", { amount: formatMoney(stats.granted, entry.balance.currency) }))
    }
    if (typeof stats.toppedUp === "number") {
      lines.push(t("balance.toppedUp", { amount: formatMoney(stats.toppedUp, entry.balance.currency) }))
    }
    if (stats.rateLimit?.requestsPerMinute !== undefined) {
      lines.push(
        t("balance.rateLimit", {
          remaining: stats.rateLimit.requestsRemaining ?? "?",
          limit: stats.rateLimit.requestsPerMinute,
        }),
      )
    }
    if (typeof stats.limitRemaining === "number") {
      lines.push(t("balance.keyLimit", { amount: formatMoney(stats.limitRemaining, entry.balance.currency) }))
    }
    if (stats.isFreeTier === true) lines.push(t("balance.freeTier"))
    if (lines.length === 0) lines.push(t("balance.noStats"))
    return lines
  }

  return (
    <box flexDirection="column" gap={1} paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          {t("balance.title")}
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          {t("dialog.escHint")}
        </text>
      </box>

      <Show when={loading()}>
        <text fg={theme.textMuted}>{t("balance.loading")}</text>
      </Show>

      <Show
        when={entries().length > 0}
        fallback={<text fg={theme.textMuted}>{t("balance.empty")}</text>}
      >
        <scrollbox maxHeight={maxHeight()}>
          <For each={entries()}>
            {(entry, index) => {
              const active = createMemo(() => selected() === index())
              const status = createMemo(() => dashboardStatus(entry))
              const color = createMemo(() => {
                const name = dashboardColor(entry, thresholds())
                if (name) return theme[name]
                if (status() === "error") return theme.error
                return theme.textMuted
              })
              return (
                <box
                  flexDirection="column"
                  paddingTop={1}
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={active() ? theme.backgroundElement : theme.backgroundPanel}
                  onMouseOver={() => setSelected(index())}
                  onMouseDown={() => setSelected(index())}
                >
                  <box flexDirection="row" justifyContent="space-between">
                    <text fg={theme.text} attributes={active() ? TextAttributes.BOLD : 0}>
                      <span style={{ fg: color() }}>{statusIcon(entry)}</span> {entry.name}
                    </text>
                    <text fg={color()}>{amountText(entry)}</text>
                  </box>
                  <text fg={theme.textMuted} wrapMode="none">
                    {detailText(entry)}
                  </text>
                  <Show when={expanded() === entry.id}>
                    <box flexDirection="column" paddingTop={1} paddingLeft={2} gap={1}>
                      <text fg={theme.textMuted}>
                        ID: {entry.id}
                        {entry.balance?.status === "ok" ? ` · ${entry.balance.currency}` : ""}
                      </text>
                      <For each={statLines(entry)}>{(line) => <text fg={theme.text}>{line}</text>}</For>
                      <Show
                        when={historyView()}
                        fallback={
                          <text fg={theme.textMuted}>{t("balance.noHistory")}</text>
                        }
                      >
                        {(view) => (
                          <box flexDirection="column">
                            <text fg={theme.textMuted}>{view().title}</text>
                            <For each={view().points}>
                              {(point) => {
                                const max = Math.max(...view().points.map((item) => item.value), 1)
                                return (
                                  <text fg={theme.textMuted} wrapMode="none">
                                    {dayLabel(point.day)} {bar(point.value, max)} {view().format(point.value)}
                                  </text>
                                )
                              }}
                            </For>
                          </box>
                        )}
                      </Show>
                    </box>
                  </Show>
                </box>
              )
            }}
          </For>
        </scrollbox>
      </Show>

      <box flexDirection="column" paddingTop={1}>
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          {t("balance.total")}: {formatMoney(totals().available)}
        </text>
        <For each={totals().otherCurrencies}>
          {(item) => (
            <text fg={theme.textMuted}>
              {t("balance.otherCurrency", { amount: formatMoney(item.amount, item.currency), currency: item.currency })}
            </text>
          )}
        </For>
        <Show when={typeof totals().dailySpend === "number"}>
          <text fg={theme.textMuted}>
            {t("balance.spentToday")}: {formatMoney(totals().dailySpend!)}
          </text>
        </Show>
        <Show when={typeof totals().weeklySpend === "number"}>
          <text fg={theme.textMuted}>
            {t("balance.spentWeek")}: {formatMoney(totals().weeklySpend!)}
          </text>
        </Show>
        <Show when={typeof totals().monthlySpend === "number"}>
          <text fg={theme.textMuted}>
            {t("balance.spentMonth")}: {formatMoney(totals().monthlySpend!)}
          </text>
        </Show>
        <Show when={totals().mostUsed}>
          {(used) => (
            <text fg={theme.textMuted}>
              {t("balance.mostUsed")}: {used().name} ({formatMoney(used().spent)})
            </text>
          )}
        </Show>
        <Show when={typeof totals().projectedDays === "number"}>
          <text fg={theme.textMuted}>{t("balance.projected", { days: totals().projectedDays! })}</text>
        </Show>
      </box>

      <Show when={config().balance?.auto_refresh === false}>
        <text fg={theme.textMuted}>{t("balance.autoOff")}</text>
      </Show>
      <text fg={theme.textMuted} wrapMode="none">
        {t("balance.hint")}
      </text>
    </box>
  )
}
