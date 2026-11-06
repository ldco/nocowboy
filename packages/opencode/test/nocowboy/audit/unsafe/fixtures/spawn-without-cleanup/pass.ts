import { spawn } from "node:child_process"

export function start(): void {
  const child = spawn("node", ["server.js"], { stdio: "ignore" })
  child.kill()
}
