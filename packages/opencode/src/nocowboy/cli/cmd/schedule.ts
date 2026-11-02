import type { Argv } from "yargs"
import { cmd } from "@/cli/cmd/cmd"
import { EOL } from "node:os"
import {
  ScheduleError,
  add,
  cancel,
  formatList,
  get,
  list,
  type AddInput,
} from "@/nocowboy/scheduler"
import { parseDuration, parseInstant } from "@/nocowboy/scheduler/duration"
import { errorText } from "@/nocowboy/scheduler/store"

function fail(message: string): void {
  process.stderr.write(`schedule: ${message}${EOL}`)
  process.exitCode = 1
}

const AddCommand = cmd({
  command: "add",
  describe: "schedule a goal or shell command (exactly one of --in, --at, --cron)",
  builder: (yargs: Argv) =>
    yargs
      .option("in", { type: "string", describe: 'one-shot delay, e.g. "10m", "1h30m"' })
      .option("at", { type: "string", describe: "one-shot absolute ISO instant" })
      .option("cron", { type: "string", describe: 'five-field cron expression in UTC, e.g. "*/15 * * * *"' })
      .option("goal", { type: "string", describe: "unattended autopilot goal to run" })
      .option("command", { type: "string", describe: "shell command to run (its real exit code is preserved)" })
      .option("cwd", { type: "string", describe: "working directory for the run" })
      .option("title", { type: "string", describe: "human title shown in schedule list" })
      .option("timeout", { type: "string", describe: "kill the run after this duration, e.g. 30m" })
      .option("max-turns", { type: "number", describe: "turn budget for a goal run" }),
  handler: async (args) => {
    const goal = args.goal?.trim()
    const shell = args.command?.trim()
    if (goal && shell) return fail("pick either --goal or --command, not both")
    if (!goal && !shell) return fail("--goal <text> or --command <shell command> is required")

    const specs = [args.in !== undefined, args.at !== undefined, args.cron !== undefined].filter(Boolean).length
    if (specs !== 1) return fail("pick exactly one of --in <duration>, --at <instant>, --cron <expression>")

    const input: AddInput = {
      commandKind: goal ? "goal" : "shell",
      command: goal ?? shell!,
      ...(args.cwd ? { cwd: args.cwd } : {}),
      ...(args.title ? { title: args.title } : {}),
    }
    try {
      if (args.in !== undefined) input.inMs = parseDuration(args.in)
      if (args.at !== undefined) input.at = parseInstant(args.at)
      if (args.cron !== undefined) input.cron = args.cron
      if (args.timeout !== undefined) input.timeoutMs = parseDuration(args.timeout)
      if (args.maxTurns !== undefined) {
        if (!Number.isInteger(args.maxTurns) || args.maxTurns <= 0) throw new ScheduleError("--max-turns must be a positive integer")
        input.maxTurns = args.maxTurns
      }
      const task = await add(input)
      process.stdout.write(
        `scheduled ${task.id} (${task.commandKind}) — next run ${new Date(task.nextRunAt!).toISOString()}${EOL}`,
      )
    } catch (err) {
      return fail(errorText(err))
    }
  },
})

const ListCommand = cmd({
  command: "list",
  describe: "list scheduled tasks and their last exit code",
  builder: (yargs: Argv) => yargs.option("json", { type: "boolean", describe: "print JSON" }),
  handler: async (args) => {
    try {
      const tasks = await list()
      if (args.json) {
        process.stdout.write(JSON.stringify(tasks, null, 2) + EOL)
        return
      }
      process.stdout.write(formatList(tasks) + EOL)
    } catch (err) {
      return fail(errorText(err))
    }
  },
})

const RemoveCommand = cmd({
  command: "remove <id>",
  aliases: ["rm", "cancel"],
  describe: "cancel a schedule (durable — it never fires again)",
  builder: (yargs: Argv) => yargs.positional("id", { type: "string", demandOption: true }),
  handler: async (args) => {
    try {
      const task = await cancel(args.id)
      process.stdout.write(`cancelled ${task.id}${EOL}`)
    } catch (err) {
      return fail(errorText(err))
    }
  },
})

const ShowCommand = cmd({
  command: "status <id>",
  describe: "show one schedule and its last run",
  builder: (yargs: Argv) => yargs.positional("id", { type: "string", demandOption: true }),
  handler: async (args) => {
    try {
      const task = await get(args.id)
      if (!task) return fail(`no schedule "${args.id}"`)
      process.stdout.write(JSON.stringify(task, null, 2) + EOL)
    } catch (err) {
      return fail(errorText(err))
    }
  },
})

export const ScheduleCommand = cmd({
  command: "schedule",
  describe: "run a goal or command later or on a cron schedule",
  builder: (yargs) => yargs.command(AddCommand).command(ListCommand).command(RemoveCommand).command(ShowCommand).demandCommand(),
  handler() {},
})
