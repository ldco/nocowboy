export function schedule(): void {
  const timer = setInterval(() => undefined, 1000)
  clearInterval(timer)
}
