export function bail(code: number): never {
  process.exit(code)
}
