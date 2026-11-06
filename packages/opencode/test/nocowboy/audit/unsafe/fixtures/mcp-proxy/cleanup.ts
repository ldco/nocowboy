import { spawn } from "node:child_process"

export function startProxy(proxyPath: string, port: number): void {
  const child = spawn("node", [proxyPath, String(port)], { detached: true, stdio: "ignore" })
  child.unref()
}
