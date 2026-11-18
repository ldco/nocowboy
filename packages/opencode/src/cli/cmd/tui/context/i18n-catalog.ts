// Provides Russian translations for TUI labels, sidebar, dialogs, errors.
// Uses `lang` from config to select language.
//
// The catalog lives in ./catalog/<domain>/{keys,ru,en}.ts: one object per
// domain, so a new interface string is a small diff instead of an edit to a
// 2500-line file. `Key` is the union of the domain key types and the
// dictionaries are merged here, so consumers keep importing from this module.

import { Config } from "@/config/config"
import { Effect, Context, Layer } from "effect"
import type { AuditKey } from "./catalog/audit/keys"
import { auditEn } from "./catalog/audit/en"
import { auditRu } from "./catalog/audit/ru"
import type { RoadmapKey } from "./catalog/roadmap/keys"
import { roadmapEn } from "./catalog/roadmap/en"
import { roadmapRu } from "./catalog/roadmap/ru"
import type { SessionKey } from "./catalog/session/keys"
import { sessionEn } from "./catalog/session/en"
import { sessionRu } from "./catalog/session/ru"
import type { SettingsKey } from "./catalog/settings/keys"
import { settingsEn } from "./catalog/settings/en"
import { settingsRu } from "./catalog/settings/ru"
import type { ShellKey } from "./catalog/shell/keys"
import { shellEn } from "./catalog/shell/en"
import { shellRu } from "./catalog/shell/ru"
import { phrases } from "./catalog/phrases"

export namespace I18n {
  export type Key = ShellKey | SessionKey | SettingsKey | RoadmapKey | AuditKey

  export type Strings = Record<Key, string>

  const ru: Strings = { ...shellRu, ...sessionRu, ...settingsRu, ...roadmapRu, ...auditRu }
  const en: Strings = { ...shellEn, ...sessionEn, ...settingsEn, ...roadmapEn, ...auditEn }

  export function getStrings(lang: string): Strings {
    if (lang.startsWith("ru")) return ru
    return en
  }
}

export class I18nService extends Context.Service<I18nService, { readonly get: (key: I18n.Key) => string }>()(
  "@nocowboy/I18n",
) {
  static readonly layer = Layer.effect(
    I18nService,
    Effect.gen(function* () {
      const cfg = yield* Config.Service
      const config = yield* cfg.get()
      const strings = I18n.getStrings(config.lang ?? "en")

      return I18nService.of({
        get: (key: I18n.Key) => strings[key] ?? `[MISSING: ${key}]`,
      })
    }),
  )
}

export { phrases }

/** Translate a registered phrase for the given language (identity when unknown). */
export function translatePhrase(text: string, lang: string): string {
  if (!lang.startsWith("ru")) return text
  return phrases[text] ?? text
}
