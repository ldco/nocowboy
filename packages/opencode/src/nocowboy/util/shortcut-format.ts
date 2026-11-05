/**
 * One formatter for every shortcut that reaches rendered text.
 *
 * The keymap exposes a binding's `sequence` as an array of `KeySequencePart`
 * objects, not a string. Interpolating that array (or a binding object, or the
 * raw `undefined` from an unbound command) into a template calls
 * `String(value)` and prints `[object Object]` / `undefined` in a tooltip.
 * This module is the single runtime boundary: whatever the keymap hands us —
 * a string, a parsed sequence, a binding, a stroke — it returns a readable
 * label, and never leaks a stringification artifact.
 *
 * Technical names stay untranslated (`Ctrl`, `Alt`, `Esc`); descriptive words
 * that have no technical spelling (`Пробел`) use the TUI language.
 */

const MODIFIERS: Readonly<Record<string, string>> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  shift: "Shift",
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  meta: "Alt",
  super: "Super",
  cmd: "Super",
  command: "Super",
  hyper: "Hyper",
}

const NAMED_KEYS: Readonly<Record<string, string>> = {
  escape: "Esc",
  esc: "Esc",
  space: "Пробел",
  spacebar: "Пробел",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Del",
  del: "Del",
  insert: "Ins",
  ins: "Ins",
  pageup: "PgUp",
  pgup: "PgUp",
  pagedown: "PgDn",
  pgdn: "PgDn",
  home: "Home",
  end: "End",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
}

/** Flags a stroke carries; the label is the human name of the modifier. */
const MODIFIER_FLAGS: readonly (readonly [string, string])[] = [
  ["ctrl", "Ctrl"],
  ["control", "Ctrl"],
  ["shift", "Shift"],
  ["alt", "Alt"],
  ["option", "Alt"],
  ["meta", "Alt"],
  ["super", "Super"],
  ["cmd", "Super"],
  ["hyper", "Hyper"],
]

/** Stringification artifacts that must never reach the screen. */
const LEAKS = new Set(["undefined", "null", "NaN", "[object Object]"])
const OBJECT_LEAK = /\[object Object\]/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isLeakText(value: string): boolean {
  return LEAKS.has(value) || OBJECT_LEAK.test(value)
}

/**
 * A single key token, not a chord: `v` -> `V`, `escape` -> `Esc`,
 * `space` -> `Пробел`. Unknown words are preserved rather than mangled.
 */
function formatKeyName(token: string): string {
  const trimmed = token.trim()
  if (!trimmed || isLeakText(trimmed)) return ""
  const lower = trimmed.toLowerCase()
  if (isLeakText(lower)) return ""
  const modifier = MODIFIERS[lower]
  if (modifier) return modifier
  const named = NAMED_KEYS[lower]
  if (named) return named
  if (/^f\d{1,2}$/.test(lower)) return lower.toUpperCase()
  if (lower.length === 1) return lower.toUpperCase()
  return trimmed
}

/** `ctrl+alt+left` -> `Ctrl+Alt+←`; a lone `v` -> `V`. */
function formatChord(chord: string): string {
  const pieces = chord
    .split("+")
    .map((piece) => piece.trim())
    .filter(Boolean)
  if (pieces.length <= 1) return formatKeyName(chord)
  return pieces.map(formatKeyName).filter(Boolean).join("+")
}

/** A plain string: a chord or a space-separated sequence. */
function formatString(value: string): string {
  const trimmed = value.trim()
  if (!trimmed || isLeakText(trimmed)) return ""
  if (trimmed.includes(",")) {
    return trimmed
      .split(",")
      .map((part) => formatString(part))
      .filter(Boolean)
      .join(", ")
  }
  return trimmed
    .split(/\s+/)
    .map((chord) => formatChord(chord))
    .filter(Boolean)
    .join(" ")
}

function formatFlags(record: Record<string, unknown>): string[] {
  const labels: string[] = []
  for (const [flag, label] of MODIFIER_FLAGS) {
    if (record[flag] !== true) continue
    if (!labels.includes(label)) labels.push(label)
  }
  return labels
}

/** A parsed `KeySequencePart`, a binding, or a raw stroke object. */
function formatRecord(record: Record<string, unknown>, depth: number): string {
  if (depth > 4) return ""
  if (Array.isArray(record.sequence)) return formatValue(record.sequence, depth + 1)
  if (isRecord(record.stroke)) return formatRecord(record.stroke, depth + 1)

  if (typeof record.tokenName === "string" || typeof record.patternName === "string") {
    if (typeof record.display === "string") return formatString(record.display)
    return formatKeyName(String(record.tokenName ?? record.patternName ?? ""))
  }

  if (isRecord(record.key)) return formatValue(record.key, depth + 1)

  const rawKey =
    typeof record.key === "string" ? record.key : typeof record.name === "string" ? record.name : undefined
  if (rawKey !== undefined) {
    const flags = formatFlags(record)
    const formatted = formatString(rawKey)
    if (!formatted) return ""
    if (flags.length === 0 || rawKey.includes("+")) return formatted
    return [...flags, formatKeyName(rawKey)].filter(Boolean).join("+")
  }

  if (typeof record.display === "string") return formatString(record.display)
  return ""
}

function formatValue(value: unknown, depth = 0): string {
  if (depth > 4) return ""
  if (typeof value === "string") return formatString(value)
  if (value === undefined || value === null) return ""
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return formatString(item)
        return isRecord(item) ? formatRecord(item, depth + 1) : ""
      })
      .filter(Boolean)
      .join(" ")
  }
  if (isRecord(value)) return formatRecord(value, depth + 1)
  return ""
}

/**
 * Human-readable shortcut text for any keymap value. Absent or unrecognised
 * values become an empty string so callers can omit the parentheses entirely.
 */
export function formatShortcut(value: unknown): string {
  const formatted = formatValue(value).trim()
  if (!formatted || isLeakText(formatted)) return ""
  return formatted
}
