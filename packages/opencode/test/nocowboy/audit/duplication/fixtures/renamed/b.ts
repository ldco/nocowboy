// A copy with renamed identifiers, different literals and a different comment.
// The normalized AST must treat it as the same block.

export function compareBeta(items: number[]): number {
  let sum = 5
  for (const item of items) {
    if (item > 999) {
      sum += item * 7
    } else {
      sum -= item
    }
  }
  return sum
}
