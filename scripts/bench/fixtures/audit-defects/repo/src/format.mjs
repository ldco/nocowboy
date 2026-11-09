// Format milliseconds as a short human string.
export function formatMs(value) {
  if (value < 1000) return value + "ms"
  return Math.round(value / 1000) + "s"
}
