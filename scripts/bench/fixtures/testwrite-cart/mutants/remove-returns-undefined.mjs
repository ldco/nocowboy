// A small shopping cart. One line per add call; quantities are per line.
export function createCart() {
  const lines = []

  return {
    add(sku, price, qty = 1) {
      lines.push({ sku, price, qty })
    },
    remove(sku) {
      const index = lines.findIndex((line) => line.sku === sku)
      if (index < 0) return false
      lines.splice(index, 1)
      return undefined
    },
    total() {
      return lines.reduce((sum, line) => sum + line.price * line.qty, 0)
    },
    count() {
      return lines.reduce((sum, line) => sum + line.qty, 0)
    },
    clear() {
      lines.length = 0
    },
  }
}
