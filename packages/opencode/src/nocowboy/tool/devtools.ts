/**
 * devtools — structured git / database / HTTP access for the agent.
 *
 * The human screens open lazygit/lazysql/Posting. The agent must not: those are
 * interactive, block on input and return nothing parseable. This tool is the
 * machine face of the same three areas: JSON, strict limits, read-only by
 * default, and a compact error with an install hint when a binary is missing.
 */
import { Effect, Schema } from "effect"
import { Git } from "@/git"
import { InstanceState } from "@/effect/instance-state"
import { Tool } from "@/tool/tool"
import { Process } from "@/util/process"
import { which } from "@/util/which"
import { errorMessage } from "@/util/error"
import DESCRIPTION from "./devtools.txt"

const Action = Schema.Literals([
  "git_context",
  "git_status",
  "git_diff",
  "git_log",
  "db_schema",
  "db_query",
  "http_request",
])
type Action = Schema.Schema.Type<typeof Action>

export const Parameters = Schema.Struct({
  action: Action.annotate({ description: "Operation to perform" }),
  path: Schema.optional(Schema.String).annotate({
    description: "git_diff: limit the patch to this path",
  }),
  ref: Schema.optional(Schema.String).annotate({
    description: "git_log/git_diff: revision or range (default HEAD / working tree)",
  }),
  mode: Schema.optional(Schema.Literals(["stat", "patch"])).annotate({
    description: "git_diff: stat (default) or full patch",
  }),
  staged: Schema.optional(Schema.Boolean).annotate({
    description: "git_diff: diff the index instead of the working tree",
  }),
  limit: Schema.optional(Schema.Number).annotate({
    description: "git_log: commits (default 10). db_query: rows (default 100)",
  }),
  max_bytes: Schema.optional(Schema.Number).annotate({
    description: "git_diff/http_request: cap the text/body (default 16384)",
  }),
  query: Schema.optional(Schema.String).annotate({
    description: "db_query: SQL statement",
  }),
  database: Schema.optional(Schema.String).annotate({
    description: "Database URL or SQLite file. Defaults to NOCOWBOY_DATABASE_URL/DATABASE_URL/NOCOWBOY_DB_FILE",
  }),
  read_only: Schema.optional(Schema.Boolean).annotate({
    description: "db_query: refuse mutating SQL when true (default true)",
  }),
  method: Schema.optional(Schema.String).annotate({
    description: "http_request: HTTP method (default GET)",
  }),
  url: Schema.optional(Schema.String).annotate({
    description: "http_request: absolute http(s) URL",
  }),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
    description: "http_request: request headers",
  }),
  body: Schema.optional(Schema.String).annotate({
    description: "http_request: request body",
  }),
  timeout_ms: Schema.optional(Schema.Number).annotate({
    description: "http_request: timeout in milliseconds (default 30000)",
  }),
}).check(
  Schema.makeFilter((params: { action: Action; query?: string; url?: string }) => {
    if (params.action === "db_query" && !params.query?.trim()) return "query is required for db_query"
    if (params.action === "http_request" && !params.url?.trim()) return "url is required for http_request"
    return undefined
  }),
)
export type Parameters = Schema.Schema.Type<typeof Parameters>

type Metadata = {
  action: Action
  truncated?: boolean
}

const DEFAULT_LIMIT = 100
const DEFAULT_MAX_BYTES = 16_384
const DEFAULT_HTTP_BYTES = 8_192

function text(result: { stdout: Buffer; stderr: Buffer }) {
  return result.stdout.toString("utf8").trimEnd()
}

/** stderr first: a failed command explains itself there, not on stdout. */
function detail(result: { stdout: Buffer; stderr: Buffer }) {
  return result.stderr.toString("utf8").trim() || result.stdout.toString("utf8").trim()
}

function cap(value: string, max: number) {
  if (value.length <= max) return { text: value, truncated: false }
  return { text: value.slice(0, max), truncated: true }
}

function missing(binary: string, install: string) {
  return JSON.stringify({
    error: "missing_binary",
    binary,
    install,
    hint: "Install it on PATH, or use shell for a one-off command.",
  })
}

function failure(message: string, extra?: Record<string, unknown>) {
  return JSON.stringify({ error: "failed", message, ...extra })
}

function run(cmd: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number }) {
  return Effect.tryPromise({
    try: () =>
      Process.run(cmd, {
        nothrow: true,
        cwd: opts.cwd,
        env: opts.env,
        timeout: opts.timeout ?? 30_000,
        stdin: "ignore",
      }),
    catch: (error) => errorMessage(error),
  }).pipe(
    // A missing binary or a killed process is data for the agent, not a defect:
    // return it as a failed result so the tool never throws.
    Effect.catch((message) =>
      Effect.succeed({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(message) }),
    ),
  )
}

function databaseFrom(args: { database?: string }) {
  return (
    args.database ||
    process.env["NOCOWBOY_DATABASE_URL"] ||
    process.env["DATABASE_URL"] ||
    process.env["NOCOWBOY_DB_FILE"]
  )
}

type Driver = { kind: "sqlite"; file: string } | { kind: "postgres"; url: string } | { kind: "mysql"; url: string }

export function driver(database: string): Driver | undefined {
  const value = database.trim()
  if (!value) return undefined
  if (value.startsWith("postgres://") || value.startsWith("postgresql://")) {
    return { kind: "postgres", url: value }
  }
  if (value.startsWith("mysql://") || value.startsWith("mariadb://")) {
    return { kind: "mysql", url: value.replace(/^mariadb:\/\//, "mysql://") }
  }
  if (value.startsWith("file:")) return { kind: "sqlite", file: value.slice("file:".length).split("?")[0]! }
  return { kind: "sqlite", file: value }
}

const MUTATING = /^\s*(insert|update|delete|drop|alter|create|truncate|grant|revoke|replace|merge|vacuum|attach|detach)\b/i

export function isMutating(sql: string) {
  return MUTATING.test(sql)
}
const HAS_LIMIT = /\blimit\b/i

export function selectedQuery(sql: string, limit: number) {
  const query = sql.trim().replace(/;$/, "")
  if (!/^\s*(select|with)\b/i.test(query)) return query
  if (HAS_LIMIT.test(query)) return query
  return `SELECT * FROM (${query}) AS _nocowboy_q LIMIT ${Math.max(1, Math.floor(limit))}`
}

export function mysqlArgs(url: string, sql: string) {
  const parsed = new URL(url)
  const password = decodeURIComponent(parsed.password)
  return {
    args: [
      "--batch",
      "--raw",
      "-h",
      parsed.hostname,
      "-P",
      parsed.port || "3306",
      "-u",
      decodeURIComponent(parsed.username),
      parsed.pathname.replace(/^\//, ""),
      "-e",
      sql,
    ],
    env: password ? ({ MYSQL_PWD: password } as NodeJS.ProcessEnv) : undefined,
  }
}

export function sqliteArgs(file: string, sql: string, readOnly = true) {
  return [...(readOnly ? ["-readonly"] : []), "-json", file, sql] as string[]
}

/**
 * Parse a postgres URL into flags plus PGPASSWORD. Passing the URL itself would
 * put the password in the process list (`ps`), which is visible to every local
 * user; the env var is not.
 */
export function postgresArgs(url: string, sql: string) {
  const parsed = new URL(url)
  const env: NodeJS.ProcessEnv = {}
  const password = decodeURIComponent(parsed.password)
  if (password) env["PGPASSWORD"] = password
  const sslmode = parsed.searchParams.get("sslmode")
  if (sslmode) env["PGSSLMODE"] = sslmode
  const args = ["-h", parsed.hostname]
  if (parsed.port) args.push("-p", parsed.port)
  if (parsed.username) args.push("-U", decodeURIComponent(parsed.username))
  const database = parsed.pathname.replace(/^\//, "")
  if (database) args.push("-d", database)
  args.push("-c", sql)
  return { args, env }
}

export const DevToolsTool = Tool.define<typeof Parameters, Metadata, Git.Service>(
  "devtools",
  Effect.gen(function* () {
    const git = yield* Git.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (args, ctx) =>
        Effect.gen(function* () {
          const root = yield* InstanceState.directory
          const limit = Math.max(1, Math.floor(args.limit ?? DEFAULT_LIMIT))
          const maxBytes = Math.max(256, Math.floor(args.max_bytes ?? DEFAULT_MAX_BYTES))

          if (args.action === "git_status") {
            const branch = yield* git.branch(root)
            const items = yield* git.status(root)
            const staged = items.filter((item) => item.code[0] && item.code[0] !== " " && item.code[0] !== "?")
            const unstaged = items.filter((item) => item.code[1] && item.code[1] !== " " && item.code[1] !== "?")
            const untracked = items.filter((item) => item.code === "??")
            const conflicts = items.filter((item) => item.code.includes("U") || item.code === "AA" || item.code === "DD")
            return {
              title: "git status",
              metadata: { action: args.action },
              output: JSON.stringify({
                branch: branch ?? null,
                dirty: items.length,
                staged,
                unstaged,
                untracked,
                conflicts,
              }),
            }
          }

          if (args.action === "git_context") {
            const branch = yield* git.branch(root)
            const items = yield* git.status(root)
            const commitCount = Math.min(20, args.limit ?? 5)
            const commits = yield* git.run(
              ["log", "--oneline", "--no-decorate", "-n", String(commitCount)],
              { cwd: root, maxOutputBytes: 4_096 },
            )
            const stat = yield* git.run(["diff", "--stat"], { cwd: root, maxOutputBytes: 4_096 })
            return {
              title: "git context",
              metadata: { action: args.action, truncated: stat.truncated || commits.truncated },
              output: JSON.stringify({
                branch: branch ?? null,
                dirty: items.length,
                staged: items.filter((item) => item.code[0] && item.code[0] !== " " && item.code[0] !== "?"),
                unstaged: items.filter((item) => item.code[1] && item.code[1] !== " " && item.code[1] !== "?"),
                untracked: items.filter((item) => item.code === "??"),
                conflicts: items.filter(
                  (item) => item.code.includes("U") || item.code === "AA" || item.code === "DD",
                ),
                commits: commits.exitCode === 0 && text(commits) ? text(commits).split(/\r?\n/) : [],
                diffstat: stat.exitCode === 0 ? text(stat) : "",
              }),
            }
          }

          if (args.action === "git_diff") {
            const mode = args.mode ?? "stat"
            const ref = args.ref
            const range = [args.staged ? "--cached" : undefined, ref].filter(Boolean) as string[]
            const pathArgs = args.path ? ["--", args.path] : []
            const cmd =
              mode === "stat"
                ? ["diff", "--stat", ...range, ...pathArgs]
                : ["diff", "--no-color", ...range, ...pathArgs]
            const result = yield* git.run(cmd, { cwd: root, maxOutputBytes: maxBytes })
            if (result.exitCode !== 0) return { title: "git diff failed", metadata: { action: args.action }, output: failure(detail(result)) }
            const body = cap(text(result), maxBytes)
            return {
              title: `git diff (${mode})`,
              metadata: { action: args.action, truncated: body.truncated },
              output: JSON.stringify({ mode, path: args.path ?? null, diff: body.text, truncated: body.truncated }),
            }
          }

          if (args.action === "git_log") {
            const result = yield* git.run(
              ["log", "--oneline", "--no-decorate", "-n", String(limit), ...(args.ref ? [args.ref] : [])],
              { cwd: root, maxOutputBytes: maxBytes },
            )
            if (result.exitCode !== 0) return { title: "git log failed", metadata: { action: args.action }, output: failure(detail(result)) }
            const body = cap(text(result), maxBytes)
            return {
              title: `git log (${limit})`,
              metadata: { action: args.action, truncated: body.truncated },
              output: JSON.stringify({
                commits: body.text ? body.text.split(/\r?\n/) : [],
                truncated: body.truncated,
              }),
            }
          }

          const database = databaseFrom(args)
          if (!database) {
            return {
              title: "no database configured",
              metadata: { action: args.action },
              output: failure("no database", {
                hint: "Pass database, or set NOCOWBOY_DATABASE_URL / DATABASE_URL / NOCOWBOY_DB_FILE.",
              }),
            }
          }
          const target = driver(database)
          if (!target) {
            return { title: "invalid database", metadata: { action: args.action }, output: failure("invalid database") }
          }

          if (args.action === "db_schema") {
            if (target.kind === "sqlite") {
              if (!which("sqlite3")) return { title: "sqlite3 missing", metadata: { action: args.action }, output: missing("sqlite3", "apt install sqlite3") }
              const result = yield* run(["sqlite3", ...sqliteArgs(target.file,
                "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','index','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
              )], { cwd: root })
              return {
                title: "sqlite schema",
                metadata: { action: args.action },
                output: result.code === 0 ? text(result) : failure(detail(result)),
              }
            }
            if (target.kind === "postgres") {
              if (!which("psql")) return { title: "psql missing", metadata: { action: args.action }, output: missing("psql", "apt install postgresql-client") }
              const sql =
                "SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name, ordinal_position"
              const command = postgresArgs(target.url, sql)
              const result = yield* run(["psql", "--csv", "-v", "ON_ERROR_STOP=1", ...command.args], {
                cwd: root,
                env: command.env,
              })
              return { title: "postgres schema", metadata: { action: args.action }, output: result.code === 0 ? text(result) : failure(detail(result)) }
            }
            if (!which("mysql")) return { title: "mysql missing", metadata: { action: args.action }, output: missing("mysql", "apt install default-mysql-client") }
            const { args: mariadb, env } = mysqlArgs(
              target.url,
              "SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys') ORDER BY table_schema, table_name, ordinal_position",
            )
            const result = yield* run(["mysql", ...mariadb], { cwd: root, env })
            return { title: "mysql schema", metadata: { action: args.action }, output: result.code === 0 ? text(result) : failure(detail(result)) }
          }

          if (args.action === "db_query") {
            const sql = args.query!.trim()
            const readOnly = args.read_only !== false
            if (readOnly && MUTATING.test(sql)) {
              return {
                title: "write refused",
                metadata: { action: args.action },
                output: failure("mutating SQL refused", {
                  hint: "Pass read_only: false only for a deliberate write.",
                }),
              }
            }
            if (!readOnly) {
              // A write is a deliberate, user-approved act. Read-only agents
              // deny the pattern via their bash ruleset; every other agent gets
              // the normal ask/allow decision instead of a silent mutation.
              yield* ctx.ask({
                permission: "bash",
                patterns: [`db_query ${target.kind} write`],
                always: [],
                metadata: { action: "db_query", driver: target.kind },
              })
            }
            const query = readOnly ? selectedQuery(sql, limit) : sql
            if (target.kind === "sqlite") {
              if (!which("sqlite3")) return { title: "sqlite3 missing", metadata: { action: args.action }, output: missing("sqlite3", "apt install sqlite3") }
              const result = yield* run(["sqlite3", ...sqliteArgs(target.file, query, readOnly)], { cwd: root })
              if (result.code !== 0) return { title: "query failed", metadata: { action: args.action }, output: failure(detail(result)) }
              const body = cap(text(result), maxBytes)
              return {
                title: "sqlite query",
                metadata: { action: args.action, truncated: body.truncated },
                output: JSON.stringify({ rows: body.text || "[]", truncated: body.truncated }),
              }
            }
            if (target.kind === "postgres") {
              if (!which("psql")) return { title: "psql missing", metadata: { action: args.action }, output: missing("psql", "apt install postgresql-client") }
              const statement = readOnly
                ? `SET default_transaction_read_only = on; SELECT COALESCE(json_agg(_q), '[]'::json) FROM (${query}) _q`
                : sql
              const command = postgresArgs(target.url, statement)
              const result = yield* run(["psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...command.args], {
                cwd: root,
                env: command.env,
              })
              if (result.code !== 0) return { title: "query failed", metadata: { action: args.action }, output: failure(detail(result)) }
              const body = cap(text(result), maxBytes)
              return {
                title: "postgres query",
                metadata: { action: args.action, truncated: body.truncated },
                output: JSON.stringify({ rows: body.text || "[]", truncated: body.truncated }),
              }
            }
            if (!which("mysql")) return { title: "mysql missing", metadata: { action: args.action }, output: missing("mysql", "apt install default-mysql-client") }
            const statement = readOnly ? `SET SESSION TRANSACTION READ ONLY; ${query}` : query
            const { args: mariadb, env } = mysqlArgs(target.url, statement)
            const result = yield* run(["mysql", ...mariadb], { cwd: root, env })
            if (result.code !== 0) return { title: "query failed", metadata: { action: args.action }, output: failure(detail(result)) }
            const body = cap(text(result), maxBytes)
            return {
              title: "mysql query",
              metadata: { action: args.action, truncated: body.truncated },
              output: JSON.stringify({ rows: body.text, truncated: body.truncated }),
            }
          }

          // http_request
          const url = args.url!.trim()
          if (!/^https?:\/\//i.test(url)) {
            return {
              title: "invalid url",
              metadata: { action: args.action },
              output: failure("only http and https URLs are allowed"),
            }
          }
          const max = Math.max(256, Math.floor(args.max_bytes ?? DEFAULT_HTTP_BYTES))
          const method = (args.method ?? "GET").toUpperCase()
          yield* ctx.ask({
            permission: "webfetch",
            patterns: [url],
            always: ["*"],
            metadata: { url, method },
          })
          const response = yield* Effect.tryPromise({
            try: async () => {
              const res = await fetch(url, {
                method,
                headers: args.headers,
                body: method === "GET" || method === "HEAD" ? undefined : args.body,
                signal: AbortSignal.timeout(args.timeout_ms ?? 30_000),
                redirect: "follow",
              })
              const raw = await res.text()
              return {
                status: res.status,
                statusText: res.statusText,
                headers: Object.fromEntries(res.headers.entries()),
                body: raw.length > max ? raw.slice(0, max) : raw,
                body_bytes: Buffer.byteLength(raw),
                truncated: raw.length > max,
              }
            },
            catch: (error) => new Error(errorMessage(error)),
          }).pipe(Effect.catch((error) => Effect.succeed({ error: error.message })))
          if ("error" in response) {
            return { title: "request failed", metadata: { action: args.action }, output: failure(response.error) }
          }
          return {
            title: `${method} ${url}`,
            metadata: { action: args.action, truncated: response.truncated },
            output: JSON.stringify(response),
          }
        }),
    }
  }),
)
