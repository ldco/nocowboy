/**
 * WCAG 2.2 contrast math.
 *
 * The audit compares only colours it can resolve: a literal hex or `rgb()`
 * value, a named CSS colour from the small standard set below, or a value read
 * from the same declaration block. A `var(--token)` or a computed expression is
 * not guessed — without both sides the pair is skipped, never reported clean.
 *
 * Pure: no filesystem, no engine.
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

const NAMED: Readonly<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  orange: "#ffa500",
  purple: "#800080",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  maroon: "#800000",
  navy: "#000080",
  teal: "#008080",
  olive: "#808000",
  lime: "#00ff00",
  aqua: "#00ffff",
  cyan: "#00ffff",
  fuchsia: "#ff00ff",
  magenta: "#ff00ff",
  transparent: "",
}

function hexPair(value: string): number {
  return Number.parseInt(value, 16)
}

/** Parse a literal colour. `undefined` means the value is not provable here. */
export function parseColor(raw: string): Rgb | undefined {
  const value = raw.trim().toLowerCase()
  if (!value) return undefined
  const named = NAMED[value]
  if (named !== undefined) return named ? parseColor(named) : undefined
  if (value.startsWith("#")) {
    const hex = value.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      return {
        r: hexPair(hex.charAt(0).repeat(2)),
        g: hexPair(hex.charAt(1).repeat(2)),
        b: hexPair(hex.charAt(2).repeat(2)),
      }
    }
    if (hex.length === 6 || hex.length === 8) {
      return { r: hexPair(hex.slice(0, 2)), g: hexPair(hex.slice(2, 4)), b: hexPair(hex.slice(4, 6)) }
    }
    return undefined
  }
  const rgb = /^rgba?\(\s*([0-9.]+)\s*[, ]\s*([0-9.]+)\s*[, ]\s*([0-9.]+)\s*(?:[,/]\s*([0-9.]+%?)\s*)?\)$/.exec(value)
  if (!rgb) return undefined
  const alpha = rgb[4]
  if (alpha !== undefined) {
    const parsed = alpha.endsWith("%") ? Number.parseFloat(alpha) / 100 : Number.parseFloat(alpha)
    if (!Number.isFinite(parsed) || parsed < 1) return undefined
  }
  return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) }
}

function channel(value: number): number {
  const srgb = value / 255
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(color: Rgb): number {
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

/** WCAG contrast ratio, 1:1 to 21:1. */
export function contrastRatio(foreground: Rgb, background: Rgb): number {
  const first = relativeLuminance(foreground)
  const second = relativeLuminance(background)
  const light = Math.max(first, second)
  const dark = Math.min(first, second)
  return (light + 0.05) / (dark + 0.05)
}

/** WCAG large text: 18.66px bold or 24px regular. */
export function isLargeText(fontSizePx: number | undefined, bold: boolean): boolean {
  if (fontSizePx === undefined) return false
  return fontSizePx >= 24 || (bold && fontSizePx >= 18.66)
}

export function formatRatio(ratio: number): string {
  return `${ratio.toFixed(2)}:1`
}
