/**
 * Text guards for dialog option rendering.
 *
 * Option fields are optional in the type, but call sites stream data from the
 * server and from plugins, so a value can still arrive as `undefined` at
 * runtime. Interpolating it (`String(option.description)`) printed the literal
 * "undefined" after every command-palette label. These helpers make an absent
 * value render as nothing, and keep the join between "no value" and "a value
 * that happens to spell a leak" explicit.
 */

const LEAKS = new Set(["undefined", "null", "NaN", "[object Object]"])

/** A renderable string, or undefined when the value is absent or a leak artifact. */
export function safeText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (!trimmed || LEAKS.has(trimmed)) return undefined
  return value
}

/**
 * Description shown after the title. Hidden when absent, when it is empty, or
 * when it merely repeats the group name (the group header already says it).
 */
export function optionDescription(description: unknown, category: unknown): string | undefined {
  const text = safeText(description)
  if (!text) return undefined
  return text === safeText(category) ? undefined : text
}

/**
 * Footer while the list is flattened (a filter is active and group headers are
 * hidden): the group name takes the footer column, the key binding otherwise.
 */
export function flatFooter(category: unknown, footer: unknown): string | undefined {
  return safeText(category) ?? safeText(footer)
}
