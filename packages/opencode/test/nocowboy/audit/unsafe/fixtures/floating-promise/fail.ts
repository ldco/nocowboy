export function ping(): void {
  fetch("http://127.0.0.1/health")
}
