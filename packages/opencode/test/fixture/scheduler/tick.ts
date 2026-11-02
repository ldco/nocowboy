// Two-process exactly-once fixture: each child runs one scheduler tick on the
// same data dir and appends to the marker only when it actually fired a task.
import { appendFile } from "node:fs/promises"
import { tick } from "../../../src/nocowboy/scheduler"

const root = process.env.SCHEDULE_ROOT
const due = Number(process.env.SCHEDULE_DUE)
const marker = process.env.SCHEDULE_MARKER
if (!root || !marker || !Number.isFinite(due)) throw new Error("SCHEDULE_ROOT, SCHEDULE_DUE and SCHEDULE_MARKER are required")

await tick({
  root,
  now: () => due,
  runner: async () => {
    await appendFile(marker, "fired\n")
    return { exitCode: 0, output: "fired" }
  },
})
