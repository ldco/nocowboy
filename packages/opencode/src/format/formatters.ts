import { mergeDeep } from "remeda"
import type { Config } from "@/config/config"
import * as Formatter from "./formatter"

type FormatterConfig = Config.Info["formatter"]

export function configureFormatters(formatters: Record<string, Formatter.Info>, config: FormatterConfig) {
  if (!config) return
  for (const item of Object.values(Formatter)) {
    formatters[item.name] = item
  }
  if (config === true) return
  for (const [name, item] of Object.entries(config)) {
    const builtIn = Formatter[name as keyof typeof Formatter]

    // Ruff and uv are both the same formatter, so disabling either should disable both.
    if (["ruff", "uv"].includes(name) && (config.ruff?.disabled || config.uv?.disabled)) {
      // TODO combine formatters so shared backends like Ruff/uv don't need linked disable handling here.
      delete formatters.ruff
      delete formatters.uv
      continue
    }
    if (item.disabled) {
      delete formatters[name]
      continue
    }
    const info = mergeDeep(builtIn ?? { extensions: [] }, item)

    formatters[name] = {
      ...info,
      name,
      extensions: info.extensions ?? [],
      enabled: builtIn && !info.command ? builtIn.enabled : async (_context) => info.command ?? false,
    }
  }
}
