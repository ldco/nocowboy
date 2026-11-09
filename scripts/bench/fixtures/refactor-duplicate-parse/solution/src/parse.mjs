export function parseDuration(value) {
  const match = /^(\d+)(ms|s|m)$/.exec(String(value).trim())
  if (!match) throw new Error(`invalid duration: ${value}`)
  const amount = Number(match[1])
  if (match[2] === "ms") return amount
  if (match[2] === "s") return amount * 1000
  return amount * 60_000
}
