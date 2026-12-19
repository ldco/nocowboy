export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const NAMED: Readonly<Record<string, [number, number, number]>> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  lime: [0, 255, 0],
  blue: [0, 0, 255],
  navy: [0, 0, 128],
  teal: [0, 128, 128],
  aqua: [0, 255, 255],
  cyan: [0, 255, 255],
  silver: [192, 192, 192],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  maroon: [128, 0, 0],
  olive: [128, 128, 0],
  purple: [128, 0, 128],
  fuchsia: [255, 0, 255],
  magenta: [255, 0, 255],
  yellow: [255, 255, 0],
  orange: [255, 165, 0],
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function hexPair(text: string): number {
  return Number.parseInt(text, 16)
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const h = ((hue % 360) + 360) % 360
  const s = clamp(saturation, 0, 1)
  const l = clamp(lightness, 0, 1)
  const chroma = (1 - Math.abs(2 * l - 1)) * s
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - chroma / 2
  let rgb: [number, number, number]
  if (h < 60) rgb = [chroma, x, 0]
  else if (h < 120) rgb = [x, chroma, 0]
  else if (h < 180) rgb = [0, chroma, x]
  else if (h < 240) rgb = [0, x, chroma]
  else if (h < 300) rgb = [x, 0, chroma]
  else rgb = [chroma, 0, x]
  return [
    Math.round((rgb[0] + m) * 255),
    Math.round((rgb[1] + m) * 255),
    Math.round((rgb[2] + m) * 255),
  ]
}

function parseAlpha(text: string | undefined): number {
  if (text === undefined) return 1
  const trimmed = text.trim()
  if (!trimmed) return 1
  if (trimmed.endsWith("%")) return clamp(Number.parseFloat(trimmed) / 100, 0, 1)
  return clamp(Number.parseFloat(trimmed), 0, 1)
}

function parseHex(digits: string): Rgba | undefined {
  if (digits.length === 3 || digits.length === 4) {
    const [r, g, b, a] = digits.split("")
    const alpha = digits.length === 4 ? hexPair(a + a) / 255 : 1
    return { r: hexPair(r + r), g: hexPair(g + g), b: hexPair(b + b), a: alpha }
  }
  if (digits.length === 6 || digits.length === 8) {
    const alpha = digits.length === 8 ? hexPair(digits.slice(6)) / 255 : 1
    return {
      r: hexPair(digits.slice(0, 2)),
      g: hexPair(digits.slice(2, 4)),
      b: hexPair(digits.slice(4, 6)),
      a: alpha,
    }
  }
  return undefined
}

function splitArgs(body: string): string[] {
  return body.split(/[,/\s]+/).filter((part) => part.length > 0)
}

function rgbChannel(part: string): number {
  if (part.endsWith("%")) return Math.round((Number.parseFloat(part) / 100) * 255)
  return Math.round(Number.parseFloat(part))
}

function parseRgb(body: string): Rgba | undefined {
  const parts = splitArgs(body)
  if (parts.length < 3) return undefined
  return {
    r: clamp(rgbChannel(parts[0]), 0, 255),
    g: clamp(rgbChannel(parts[1]), 0, 255),
    b: clamp(rgbChannel(parts[2]), 0, 255),
    a: parseAlpha(parts[3]),
  }
}

function parseHsl(body: string): Rgba | undefined {
  const parts = splitArgs(body)
  if (parts.length < 3) return undefined
  const saturation = Number.parseFloat(parts[1]) / 100
  const lightness = Number.parseFloat(parts[2]) / 100
  const [r, g, b] = hslToRgb(Number.parseFloat(parts[0]), saturation, lightness)
  return { r, g, b, a: parseAlpha(parts[3]) }
}

/** Parse a CSS colour literal. Returns `undefined` when the value is not a literal colour. */
export function parseColor(value: string): Rgba | undefined {
  const text = value.trim().toLowerCase()
  if (!text || text === "transparent" || text === "currentcolor") return undefined
  const named = NAMED[text]
  if (named) return { r: named[0], g: named[1], b: named[2], a: 1 }

  const hex = /^#([0-9a-f]{3,8})$/.exec(text)
  if (hex) return parseHex(hex[1])

  const rgb = /^rgba?\(([^)]+)\)$/.exec(text)
  if (rgb) return parseRgb(rgb[1])

  const hsl = /^hsla?\(([^)]+)\)$/.exec(text)
  if (hsl) return parseHsl(hsl[1])
  return undefined
}
