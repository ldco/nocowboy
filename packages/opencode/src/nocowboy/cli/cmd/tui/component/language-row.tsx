/**
 * Language switcher for the TUI settings.
 *
 * Writes `lang` to the config and updates the local sync state, so the i18n
 * bridge re-renders every label immediately and the choice survives a restart.
 * If `tui.json` pins a language, that value wins over the project config; the
 * row says so instead of silently ignoring the click.
 */
import { createMemo, For, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { useSync } from "@tui/context/sync"
import { useSDK } from "@tui/context/sdk"
import { useProject } from "@tui/context/project"
import { useTuiConfig } from "@tui/context/tui-config"
import { useToast } from "@tui/ui/toast"
import { resolveLanguage, isLanguage, LANGUAGES, type Language } from "@tui/context/language"
import { t, useI18n } from "@tui/context/i18n"

const LABELS: Record<Language, string> = {
  ru: "Русский",
  en: "English",
}

export function LanguageRow() {
  const { theme } = useTheme()
  const sync = useSync()
  const sdk = useSDK()
  const project = useProject()
  const toast = useToast()
  const tui = useTuiConfig()
  useI18n()

  const current = createMemo(() =>
    resolveLanguage({
      tui: tui.lang,
      config: (sync.data.config as { lang?: string } | undefined)?.lang,
    }),
  )
  const pinned = createMemo(() => isLanguage(tui.lang))

  const select = (lang: Language) => {
    if (current() === lang) return
    const dir = project.instance.directory() ?? ""
    const previous = (sync.data.config as Record<string, unknown> | undefined) ?? {}
    sync.set("config", { ...previous, lang } as typeof sync.data.config)
    sdk.client.config
      .update({ directory: dir, config: { lang } })
      .then((response: { error?: unknown }) => {
        if (!response?.error) return
        sync.set("config", previous as typeof sync.data.config)
        toast.show({ message: t("settings.saveFailed", { field: t("settings.language") }), variant: "error" })
      })
      .catch((error: unknown) => {
        sync.set("config", previous as typeof sync.data.config)
        toast.show({ message: String(error), variant: "error" })
      })
  }

  return (
    <box flexDirection="column">
      <text attributes={TextAttributes.BOLD} fg={theme.text}>
        {t("settings.language")}
      </text>
      <box flexDirection="row" gap={2}>
        <For each={LANGUAGES}>
          {(lang) => (
            <text
              fg={current() === lang ? theme.accent : theme.textMuted}
              attributes={current() === lang ? TextAttributes.BOLD : 0}
              onMouseDown={() => select(lang)}
            >
              {current() === lang ? `[${LABELS[lang]}]` : LABELS[lang]}
            </text>
          )}
        </For>
      </box>
      <Show when={pinned()}>
        <text fg={theme.textMuted} wrapMode="word">
          {t("settings.languagePinned")}
        </text>
      </Show>
    </box>
  )
}
