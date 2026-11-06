export function duplicated(value: number): number {
  let doubled = value * 2
  doubled += value
  doubled -= 1
  return doubled
}
