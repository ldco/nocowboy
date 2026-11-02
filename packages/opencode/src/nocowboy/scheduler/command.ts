import type { Command } from "@/command"
import { add, cancel, formatList, formatTask, get, list, type AddInput, type SchedulerOptions } from "./index"
import { parseDuration, parseInstant } from "./duration"
import { ScheduleError, errorText } from "./store"

const TEMPLATE = `# /schedule — unattended schedules

This command is handled deterministically by the harness; a model turn is not
started. If you are reading this, the interception was bypassed — answer with
the usage below instead of inventing work.

Usage:
- /schedule list
- /schedule add --in 10m --goal <goal text>
- /schedule add --in 10m --command "<shell command>"
- /schedule add --cron "*/15 * * * *" --goal <goal text>
- /schedule add --at 2026-11-02T12:00:00Z --command "<shell command>"
- /schedule remove <id>   (durable cancel; never fires again)

Schedules are stored in the NoCowboy data dir and fire exactly once even when
several NoCowboy processes share that dir. A running NoCowboy process (TUI or
\`nocowboy serve\`) executes due tasks; a stopped process cannot fire them.
`

export function scheduleCommand(): Command.Info {
  return {
    name: "schedule",
    description: "Run a goal or command later or on a cron schedule (add/list/remove)",
    when: "When a goal or shell command should run unattended at a later time or repeatedly.",
    agent: "auto",
    template: TEMPLATE,
    hints: ["$ARGUMENTS"],
  }
}

export type ParsedSchedule =
  | { action: "list" }
  | { action: "status"; id: string }
  | { action: "remove"; id: string }
  | { action: "add"; input: AddInput }
  | { action: "usage"; error: string }

/** Quote-aware split for `/schedule ...` arguments. */
export function tokenize(input: string): string[] {
  const tokens: string[] = []
  let current = ""
  let quote: '"' | "'" | undefined
  let escaping = false
  for (const char of input) {
    if (escaping) {
      current += char
      escaping = false
      continue
    }
    if (char === "\\" && quote !== "'") {
      escaping = true
      continue
    }
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += char
  }
  if (escaping) current += "\\"
  if (quote) throw new ScheduleError(`unterminated ${quote === '"' ? "double" : "single"} quote`)
  if (current.length > 0) tokens.push(current)
  return tokens
}

function splitFlag(token: string): { flag: string; inline?: string } {
  const index = token.indexOf("=")
  if (!token.startsWith("--") || index === -1) return { flag: token }
  return { flag: token.slice(0, index), inline: token.slice(index + 1) }
}

/** Parse `/schedule ...` arguments. Pure — no I/O — so the usage matrix is testable. */
export function parseScheduleCommand(input: string): ParsedSchedule {
  let tokens: string[]
  try {
    tokens = tokenize(input.trim())
  } catch (err) {
    return { action: "usage", error: errorText(err) }
  }
  if (tokens.length === 0) return { action: "list" }
  const verb = tokens[0]!
  const rest = tokens.slice(1)

  if (verb === "list" || verb === "ls") {
    if (rest.length > 0) return { action: "usage", error: "`/schedule list` takes no arguments" }
    return { action: "list" }
  }
  if (verb === "remove" || verb === "cancel" || verb === "rm") {
    if (rest.length !== 1) return { action: "usage", error: `\`/schedule ${verb} <id>\` needs exactly one id` }
    return { action: "remove", id: rest[0]! }
  }
  if (verb === "status" || verb === "show") {
    if (rest.length !== 1) return { action: "usage", error: "`/schedule status <id>` needs exactly one id" }
    return { action: "status", id: rest[0]! }
  }
  if (verb !== "add") {
    return { action: "usage", error: `unknown /schedule action "${verb}" — use add, list, status, or remove` }
  }

  const flags: Record<string, string> = {}
  let i = 0
  while (i < rest.length) {
    const { flag, inline } = splitFlag(rest[i]!)
    if (!flag.startsWith("--")) return { action: "usage", error: `unexpected argument "${rest[i]}"` }
    if (flag === "--goal" || flag === "--command") {
      // The command/goal is the rest of the line, so its text needs no quoting.
      const value = inline !== undefined ? inline : rest.slice(i + 1).join(" ")
      if (!value.trim()) return { action: "usage", error: `${flag} needs text` }
      if (flags[flag] !== undefined) return { action: "usage", error: `${flag} was given twice` }
      flags[flag] = value
      i = rest.length
      continue
    }
    const value = inline !== undefined ? inline : rest[i + 1]
    if (value === undefined) return { action: "usage", error: `${flag} needs a value` }
    if (flags[flag] !== undefined) return { action: "usage", error: `${flag} was given twice` }
    flags[flag] = value
    i += inline !== undefined ? 1 : 2
  }

  const goal = flags["--goal"]
  const shell = flags["--command"]
  if (goal !== undefined && shell !== undefined) {
    return { action: "usage", error: "pick either --goal or --command, not both" }
  }
  if (goal === undefined && shell === undefined) {
    return { action: "usage", error: "--goal <text> or --command <shell command> is required" }
  }

  const specs = ["--in", "--at", "--cron"].filter((flag) => flags[flag] !== undefined)
  if (specs.length !== 1) {
    return { action: "usage", error: "pick exactly one of --in <duration>, --at <instant>, --cron <expression>" }
  }

  const input_: AddInput = {
    commandKind: goal !== undefined ? "goal" : "shell",
    command: (goal ?? shell)!,
  }
  try {
    if (flags["--in"] !== undefined) input_.inMs = parseDuration(flags["--in"]!)
    if (flags["--at"] !== undefined) input_.at = parseInstant(flags["--at"]!)
    if (flags["--cron"] !== undefined) input_.cron = flags["--cron"]!
    if (flags["--cwd"] !== undefined) input_.cwd = flags["--cwd"]!
    if (flags["--title"] !== undefined) input_.title = flags["--title"]!
    if (flags["--timeout"] !== undefined) input_.timeoutMs = parseDuration(flags["--timeout"]!)
    if (flags["--max-turns"] !== undefined) {
      const turns = Number(flags["--max-turns"])
      if (!Number.isInteger(turns) || turns <= 0) throw new ScheduleError("--max-turns must be a positive integer")
      input_.maxTurns = turns
    }
  } catch (err) {
    return { action: "usage", error: errorText(err) }
  }
  return { action: "add", input: input_ }
}

/** Run the deterministic `/schedule` action and return the text shown in the TUI. */
export async function handleScheduleCommand(
  arguments_: string,
  options: SchedulerOptions = {},
): Promise<{ kind: "handled"; output: string }> {
  try {
    const parsed = parseScheduleCommand(arguments_)
    if (parsed.action === "usage") return { kind: "handled", output: `Schedule: ${parsed.error}\n\n${usage()}` }
    if (parsed.action === "list") return { kind: "handled", output: formatList(await list(options)) }
    if (parsed.action === "status") {
      const task = await get(parsed.id, options)
      if (!task) return { kind: "handled", output: `Schedule: no task "${parsed.id}".` }
      const last = task.runs.at(-1)
      return {
        kind: "handled",
        output: [
          formatTask(task),
          `created: ${new Date(task.createdAt).toISOString()}`,
          `runs: ${task.runs.length}`,
          ...(last
            ? [`last run: ${last.status} exit=${last.exitCode ?? "-"} fired=${new Date(last.firedAt).toISOString()}`]
            : []),
          ...(last?.error ? [`last error: ${last.error}`] : []),
        ].join("\n"),
      }
    }
    if (parsed.action === "remove") {
      const task = await cancel(parsed.id, options)
      return { kind: "handled", output: `Cancelled schedule ${task.id}. It will never fire again.` }
    }
    const task = await add(parsed.input, options)
    return {
      kind: "handled",
      output: `Scheduled ${task.id} (${task.commandKind}) — next run ${new Date(task.nextRunAt!).toISOString()}.`,
    }
  } catch (err) {
    return { kind: "handled", output: `Schedule error: ${errorText(err)}` }
  }
}

function usage(): string {
  return [
    "Usage:",
    "  /schedule list",
    "  /schedule add --in 10m --goal <goal text>",
    "  /schedule add --in 10m --command \"<shell command>\"",
    "  /schedule add --cron \"*/15 * * * *\" --goal <goal text>",
    "  /schedule add --at 2026-11-02T12:00:00Z --command \"<shell command>\"",
    "  /schedule status <id>",
    "  /schedule remove <id>",
  ].join("\n")
}
