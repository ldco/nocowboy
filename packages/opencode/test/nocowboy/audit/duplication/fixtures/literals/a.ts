export function clampValue(): number {
  const minimum = 10
  const maximum = 20
  return Math.min(maximum, Math.max(minimum, 15))
}
