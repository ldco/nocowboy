export function clampValue(): number {
  const minimum = 1
  const maximum = 2
  return Math.min(maximum, Math.max(minimum, 3))
}
