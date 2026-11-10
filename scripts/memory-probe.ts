#!/usr/bin/env bun
/**
 * memory-probe.ts — measure what the retention windows actually hold.
 *
 * The 6 h two-tab soak is the real acceptance test, but it cannot be the only
 * evidence: "RSS stayed under 6 GiB" is impossible to attribute without knowing
 * how much history the client would have retained. This probe builds the same
 * synthetic shape the window tests use (2 000 messages × 4 KB of tool output),
 * feeds it through both retention policies, and prints the retained bytes
 * before/after next to the process RSS and the cgroup `anon` figure the harness
 * launcher watches.
 *
 * Usage:
 *   bun scripts/memory-probe.ts
 *   bun scripts/memory-probe.ts --messages 4000 --output-bytes 8192
 *
 * Exit code is 0 for any result: this is a measurement, not a gate.
 */
import fs from "fs"
import { planTrim, PART_WINDOW_BYTES } from "../packages/opencode/src/cli/cmd/tui/context/part-window"
import { planViewTrim, TIMELINE_WINDOW_BYTES } from "../packages/app/src/state/timeline-window"

function flag(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const value = Number(process.argv[index + 1])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

const messages = flag("messages", 20_000)
const outputBytes = flag("output-bytes", 8_192)

function part(id: string, messageID: string, output: string) {
  return {
    id,
    sessionID: "ses_probe",
    messageID,
    type: "tool" as const,
    callID: `call_${id}`,
    tool: "grep",
    state: {
      status: "completed" as const,
      input: { pattern: "needle" },
      output,
      title: "grep needle",
      metadata: { matches: 1 },
      time: { start: 1, end: 2 },
    },
  }
}

const output = "x".repeat(outputBytes)
const ids = Array.from({ length: messages }, (_, index) => `msg_${index}`)
const tuiParts = Object.fromEntries(ids.map((id) => [id, [part(`part_${id}`, id, output)]]))
const webParts = Object.fromEntries(
  ids.map((id) => [
    `part_${id}`,
    {
      id: `part_${id}`,
      messageID: id,
      sessionID: "ses_probe",
      type: "tool",
      tool: { name: "grep", status: "completed", title: "grep needle", output, metadata: { matches: 1 } },
    },
  ]),
)
const tuiMessages = ids.map((id) => ({ id }))
const webMessages = ids.map((id) => ({ id, role: "assistant", partIDs: [`part_${id}`] }))

const cgroupStat = "/sys/fs/cgroup/memory.stat"
function anonBytes(): number | undefined {
  try {
    for (const line of fs.readFileSync(cgroupStat, "utf8").split("\n")) {
      const fields = line.trim().split(/\s+/)
      if (fields[0] === "anon" && fields.length > 1) {
        const value = Number(fields[1])
        return Number.isFinite(value) ? value : undefined
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

const tuiPlan = planTrim({ messages: tuiMessages, parts: tuiParts })
const webPlan = planViewTrim({ messages: webMessages, parts: webParts })
const rss = process.memoryUsage().rss
const anon = anonBytes()

console.log(
  JSON.stringify(
    {
      synthetic: { messages, outputBytes, rawBytes: messages * outputBytes },
      tuiWindow: {
        budgetBytes: PART_WINDOW_BYTES,
        retainedBefore: tuiPlan.before,
        retainedAfter: tuiPlan.after,
        trimmedMessages: tuiPlan.messageIDs.length,
        overBudget: tuiPlan.overBudget,
      },
      webWindow: {
        budgetBytes: TIMELINE_WINDOW_BYTES,
        retainedBefore: webPlan.before,
        retainedAfter: webPlan.after,
        trimmedMessages: webPlan.messageIDs.length,
        overBudget: webPlan.overBudget,
      },
      process: {
        rssBytes: rss,
        rssMiB: Math.round(rss / (1024 * 1024)),
        cgroupAnonBytes: anon ?? null,
        cgroupAnonMiB: anon === undefined ? null : Math.round(anon / (1024 * 1024)),
      },
    },
    null,
    2,
  ),
)
