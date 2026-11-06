export function computeAlpha(input: number[]): number {
  let total = 0
  for (const value of input) {
    if (value > 10) {
      total += value * 2
    } else {
      total -= value
    }
  }
  return total
}
