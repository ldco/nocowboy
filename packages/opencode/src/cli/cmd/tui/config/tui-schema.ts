import { ConfigPlugin } from "@/config/plugin"
import { TuiKeybind } from "./keybind"
import { Schema } from "effect"
import { isRecord } from "@/util/record"
import { Filesystem } from "@/util/filesystem"
import { TuiAttentionSoundNames, type TuiAttentionSoundName } from "@nocowboy/plugin/tui"
import { TitleIcon } from "./title-icon"

export type TuiAttentionSoundPaths = Partial<Record<TuiAttentionSoundName, string>>

export function isAttentionSoundName(value: string): value is TuiAttentionSoundName {
  return TuiAttentionSoundNames.includes(value as TuiAttentionSoundName)
}

export function resolveAttentionSoundPaths(
  root: string,
  sounds: unknown,
  options?: { trim?: boolean },
): TuiAttentionSoundPaths {
  if (!isRecord(sounds)) return {}
  return Object.fromEntries(
    Object.entries(sounds).flatMap(([name, file]) => {
      if (!isAttentionSoundName(name)) return []
      if (typeof file !== "string") return []
      const value = options?.trim ? file.trim() : file
      if (!value) return []
      return [[name, Filesystem.resolveFilePath(root, value)]]
    }),
  )
}

export const KeymapLeaderTimeoutDefault = 2000
const KeymapLeaderTimeout = Schema.Int.check(Schema.isGreaterThan(0)).annotate({
  description: "Leader key timeout in milliseconds",
})

const TuiAttentionSounds = Schema.Struct({
  default: Schema.optional(Schema.String),
  question: Schema.optional(Schema.String),
  permission: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  done: Schema.optional(Schema.String),
  subagent_done: Schema.optional(Schema.String),
})

export const ScrollSpeed = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0.001))

export const ScrollAcceleration = Schema.Struct({
  enabled: Schema.Boolean.annotate({ description: "Enable scroll acceleration" }),
}).annotate({ description: "Scroll acceleration settings" })

export const DiffStyle = Schema.Literals(["auto", "stacked"]).annotate({
  description: "Control diff rendering style: 'auto' adapts to terminal width, 'stacked' always shows single column",
})

export const Attention = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  notifications: Schema.optional(Schema.Boolean),
  desktop: Schema.optional(Schema.Boolean).annotate({
    description: "Use the OS notification daemon (KDE/GNOME/XFCE) when a D-Bus session is available; falls back to terminal notifications",
  }),
  sound: Schema.optional(Schema.Boolean),
  volume: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1))),
  sound_pack: Schema.optional(Schema.String),
  sounds: Schema.optional(TuiAttentionSounds),
}).annotate({ description: "Attention notification and sound settings" })

export const IconPreference = Schema.Literals(["auto", "nerd", "unicode", "ascii"]).annotate({
  description:
    "Icon rendering tier. 'auto' uses the Nerd Font glyphs on a UTF-8 terminal and plain ASCII elsewhere; 'nerd' forces Nerd Font glyphs; 'unicode' uses BMP symbols for terminals without the patched font; 'ascii' uses plain ASCII and always renders.",
})

export const TuiInfo = Schema.Struct({
  $schema: Schema.optional(Schema.String),
  theme: Schema.optional(Schema.String),
  lang: Schema.optional(Schema.Literals(["ru", "en"])).annotate({
    description: "Interface language for this TUI (ru or en). Overrides the project config language.",
  }),
  icons: Schema.optional(IconPreference),
  keybinds: Schema.optional(TuiKeybind.KeybindOverrides),
  plugin: Schema.optional(Schema.Array(ConfigPlugin.Spec)),
  plugin_enabled: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  leader_timeout: Schema.optional(KeymapLeaderTimeout),
  attention: Schema.optional(Attention),
  title_icon: Schema.optional(TitleIcon.Value),
  scroll_speed: Schema.optional(ScrollSpeed).annotate({
    description: "TUI scroll speed",
  }),
  scroll_acceleration: Schema.optional(ScrollAcceleration),
  diff_style: Schema.optional(DiffStyle),
  mouse: Schema.optional(Schema.Boolean).annotate({ description: "Enable or disable mouse capture (default: true)" }),
})
