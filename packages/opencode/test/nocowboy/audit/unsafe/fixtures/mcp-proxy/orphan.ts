import { spawn } from "node:child_process"

export function startProxy(proxyPath: string, port: number): void {
  spawn("node", [proxyPath, String(port)], { detached: true, stdio: "ignore" })
}
