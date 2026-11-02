// S1 — cost of a Go sidecar boundary (spawn per call vs persistent daemon).
// Evidence artifact for ADR-007; not part of the product build.
import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"

const HERE = dirname(import.meta.path)
const SIDECAR = process.argv[2] ?? join(HERE, "sidecar")

if (!existsSync(SIDECAR)) {
  console.error(`sidecar binary not found at ${SIDECAR}. Build it first: go build -o sidecar sidecar.go`)
  process.exit(2)
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]!
}

function report(label: string, values: number[]): void {
  console.log(
    `${label}: n=${values.length} median=${median(values).toFixed(2)}ms p95=${p95(values).toFixed(2)}ms ` +
      `min=${Math.min(...values).toFixed(2)}ms max=${Math.max(...values).toFixed(2)}ms`,
  )
}

// 1. spawn-per-call
const spawnTimes: number[] = []
for (let i = 0; i < 50; i++) {
  const started = performance.now()
  const result = spawnSync(SIDECAR, [], { input: JSON.stringify({ n: 10 }) + "\n" })
  spawnTimes.push(performance.now() - started)
  if (result.status !== 0) {
    console.error(`sidecar failed: ${result.stderr}`)
    process.exit(2)
  }
}
report("sidecar spawn-per-call (go, JSON over stdio)", spawnTimes)

// 2. persistent daemon, one request per call
const child = spawn(SIDECAR, [], { stdio: ["pipe", "pipe", "inherit"] })
let buffer = ""
const pending: Array<(line: string) => void> = []
child.stdout!.on("data", (chunk: Buffer) => {
  buffer += chunk.toString()
  let newline = buffer.indexOf("\n")
  while (newline >= 0) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    pending.shift()?.(line)
    newline = buffer.indexOf("\n")
  }
})
function call(n: number): Promise<string> {
  return new Promise((resolve) => {
    pending.push(resolve)
    child.stdin!.write(JSON.stringify({ n }) + "\n")
  })
}
const ipcTimes: number[] = []
for (let i = 0; i < 1000; i++) {
  const started = performance.now()
  await call(10)
  ipcTimes.push(performance.now() - started)
}
child.kill()
report("sidecar persistent per-call IPC", ipcTimes)
