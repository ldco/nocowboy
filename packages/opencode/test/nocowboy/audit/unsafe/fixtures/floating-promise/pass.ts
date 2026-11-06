export async function ping(): Promise<void> {
  await fetch("http://127.0.0.1/health")
}
