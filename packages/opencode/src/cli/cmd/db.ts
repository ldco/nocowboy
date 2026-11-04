import type { Argv } from "yargs"
import { spawn } from "child_process"
import { Database } from "@/storage/db"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { Database as BunDatabase } from "bun:sqlite"
import { UI } from "../ui"
import { cmd } from "./cmd"
import { JsonMigration } from "@/storage/json-migration"
import { Retention } from "@/storage/retention" // nocowboy_change - dev DB retention (daemon leak amplifier)
import { EOL } from "os"
import { errorMessage } from "../../util/error"

const QueryCommand = cmd({
  command: "$0 [query]",
  describe: "open an interactive sqlite3 shell or run a query",
  builder: (yargs: Argv) => {
    return yargs
      .positional("query", {
        type: "string",
        describe: "SQL query to execute",
      })
      .option("format", {
        type: "string",
        choices: ["json", "tsv"],
        default: "tsv",
        describe: "Output format",
      })
  },
  handler: async (args: { query?: string; format: string }) => {
    const query = args.query as string | undefined
    if (query) {
      const db = new BunDatabase(Database.getPath(), { readonly: true })
      try {
        const result = db.query(query).all() as Record<string, unknown>[]
        if (args.format === "json") {
          console.log(JSON.stringify(result, null, 2))
        } else if (result.length > 0) {
          const keys = Object.keys(result[0])
          console.log(keys.join("\t"))
          for (const row of result) {
            console.log(keys.map((k) => row[k]).join("\t"))
          }
        }
      } catch (err) {
        UI.error(errorMessage(err))
        process.exit(1)
      }
      db.close()
      return
    }
    const child = spawn("sqlite3", [Database.getPath()], {
      stdio: "inherit",
      windowsHide: true,
    })
    await new Promise((resolve) => child.on("close", resolve))
  },
})

const PathCommand = cmd({
  command: "path",
  describe: "print the database path",
  handler: () => {
    console.log(Database.getPath())
  },
})

const MigrateCommand = cmd({
  command: "migrate",
  describe: "migrate JSON data to SQLite (merges with existing data)",
  handler: async () => {
    const sqlite = new BunDatabase(Database.getPath())
    const tty = process.stderr.isTTY
    const width = 36
    const orange = "\x1b[38;5;214m"
    const muted = "\x1b[0;2m"
    const reset = "\x1b[0m"
    let last = -1
    if (tty) process.stderr.write("\x1b[?25l")
    try {
      const stats = await JsonMigration.run(drizzle({ client: sqlite }), {
        progress: (event) => {
          const percent = Math.floor((event.current / event.total) * 100)
          if (percent === last) return
          last = percent
          if (tty) {
            const fill = Math.round((percent / 100) * width)
            const bar = `${"■".repeat(fill)}${"･".repeat(width - fill)}`
            process.stderr.write(
              `\r${orange}${bar} ${percent.toString().padStart(3)}%${reset} ${muted}${event.current}/${event.total}${reset} `,
            )
          } else {
            process.stderr.write(`sqlite-migration:${percent}${EOL}`)
          }
        },
      })
      if (tty) process.stderr.write("\n")
      if (tty) process.stderr.write("\x1b[?25h")
      else process.stderr.write(`sqlite-migration:done${EOL}`)
      UI.println(
        `Migration complete: ${stats.projects} projects, ${stats.sessions} sessions, ${stats.messages} messages`,
      )
      if (stats.errors.length > 0) {
        UI.println(`${stats.errors.length} errors occurred during migration`)
      }
    } catch (err) {
      if (tty) process.stderr.write("\x1b[?25h")
      UI.error(`Migration failed: ${errorMessage(err)}`)
      process.exit(1)
    } finally {
      sqlite.close()
    }
  },
})

const PruneCommand = cmd({
  command: "prune",
  describe: "delete messages and parts older than --days and VACUUM the database",
  builder: (yargs: Argv) =>
    yargs
      .option("days", {
        type: "number",
        default: 30,
        describe: "Keep messages newer than this many days",
      })
      .option("dry-run", {
        type: "boolean",
        default: false,
        describe: "Report counts and before/after bytes without deleting anything",
      }),
  handler: async (args: { days: number; dryRun?: boolean }) => {
    if (!Number.isFinite(args.days) || args.days < 0) {
      UI.error(`--days must be a non-negative number, got ${args.days}`)
      process.exit(1)
    }
    const file = Database.getPath()
    const sqlite = new BunDatabase(file)
    try {
      const cutoff = Retention.cutoffFromDays(args.days)
      if (args.dryRun) {
        const plan = Retention.plan(sqlite, cutoff, file)
        UI.println(`before: ${plan.beforeBytes} bytes`)
        UI.println(`after: ${plan.afterBytes} bytes (estimated; dry run deletes nothing and does not VACUUM)`)
        UI.println(
          `would delete: ${plan.messages.count} messages (${plan.messages.bytes} bytes), ` +
            `${plan.parts.count} parts (${plan.parts.bytes} bytes), ` +
            `${plan.sessionMessages.count} session_messages (${plan.sessionMessages.bytes} bytes)`,
        )
        return
      }
      const before = Retention.fileBytes(file)
      const result = Retention.prune(sqlite, cutoff)
      Retention.vacuum(sqlite)
      const after = Retention.fileBytes(file)
      UI.println(`before: ${before} bytes`)
      UI.println(`after: ${after} bytes`)
      UI.println(
        `deleted: ${result.messages} messages, ${result.parts} parts, ${result.sessionMessages} session_messages`,
      )
    } catch (err) {
      UI.error(errorMessage(err))
      process.exit(1)
    } finally {
      sqlite.close()
    }
  },
})

const VacuumCommand = cmd({
  command: "vacuum",
  describe: "reclaim unused space in the database",
  handler: async () => {
    const file = Database.getPath()
    const before = Retention.fileBytes(file)
    const sqlite = new BunDatabase(file)
    try {
      Retention.vacuum(sqlite)
    } catch (err) {
      UI.error(errorMessage(err))
      process.exit(1)
    } finally {
      sqlite.close()
    }
    UI.println(`before: ${before} bytes`)
    UI.println(`after: ${Retention.fileBytes(file)} bytes`)
  },
})

export const DbCommand = cmd({
  command: "db",
  describe: "database tools",
  builder: (yargs: Argv) => {
    return yargs
      .command(QueryCommand)
      .command(PathCommand)
      .command(MigrateCommand)
      .command(PruneCommand)
      .command(VacuumCommand)
      .demandCommand()
  },
  handler: () => {},
})
