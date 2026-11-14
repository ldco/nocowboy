// nocowboy_change - fd probe: install the worker guard before the TUI modules
// capture the constructors.
import { mark as fdMark } from "@/nocowboy/diagnostics/fd-probe"
import { cmd } from "@/cli/cmd/cmd"
import { Rpc } from "@/util/rpc"
import { type rpc } from "@/nocowboy/cli/cmd/tui/worker"
import path from "path"
import { text as streamText } from "node:stream/consumers"
import { fileURLToPath } from "url"
import { UI } from "@/cli/ui"
import * as Log from "@nocowboy/core/util/log"
import { errorMessage } from "@/util/error"
import { withTimeout } from "@/util/timeout"
import { withNetworkOptions, resolveNetworkOptionsNoConfig } from "@/cli/network"
import { Filesystem } from "@/util/filesystem"
import type { GlobalEvent } from "@nocowboy/sdk/v2"
import type { EventSource } from "@tui/context/sdk"
import { win32DisableProcessedInput, win32InstallCtrlCGuard } from "@tui/win32"
import { t } from "@tui/context/i18n"
import { importCloudSession, validateCloudFork } from "@/nocowboy/cloud-session"
import { LastSession } from "./last-session"
import { createNocowboyClient } from "@nocowboy/sdk/v2"
import { writeHeapSnapshot } from "v8"
import { TuiConfig } from "@tui/config/tui"
import { ClientId } from "@/server/client-id"
import {
  KILO_PROCESS_ROLE,
  KILO_RUN_ID,
  ensureRunID,
  sanitizedProcessEnv,
} from "@nocowboy/core/util/opencode-process"
import { validateSession } from "./validate-session"

declare global {
  const NOCOWBOY_WORKER_PATH: string
}

type RpcClient = ReturnType<typeof Rpc.client<typeof rpc>>

type TuiInput = Parameters<typeof import("./app").tui>[0]

async function start(input: TuiInput) {
  try {
    const { existsSync, mkdirSync, writeFileSync } = await import("fs")
    const { join } = await import("path")
    const { execSync } = await import("child_process")
    // Project docs belong to the repository, not to whichever subdirectory the
    // TUI was launched from. Using cwd here bootstrapped a stray docs/roadmap.json
    // inside packages/opencode (which then shadowed the real roadmap and hid
    // verification behind a "no features" roadmap).
    const projectRoot = (() => {
      try {
        const root = execSync("git rev-parse --show-toplevel", {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 5000,
          killSignal: "SIGKILL",
        }).trim()
        return root.length > 0 ? root : process.cwd()
      } catch {
        return process.cwd()
      }
    })()
    const roadmapPath = join(projectRoot, "docs", "roadmap.json")
    if (!existsSync(roadmapPath)) {
      // Check if we're in a git repo (saveguard). Outside git we skip roadmap
      // auto-init — but must NOT bail out of start(), or the TUI never launches.
      const inGitRepo = (() => {
        try {
          execSync("git rev-parse --is-inside-work-tree", { stdio: "ignore", timeout: 5000, killSignal: "SIGKILL" })
          return true
        } catch {
          return false
        }
      })()
      if (inGitRepo) {
        const docsDir = join(projectRoot, "docs")
        if (!existsSync(docsDir)) mkdirSync(docsDir, { recursive: true })
        const attestationsDir = join(docsDir, "attestations")
        if (!existsSync(attestationsDir)) mkdirSync(attestationsDir, { recursive: true })

        const template = {
          versions: [{ tag: "v0.1.0", description: "Initial" }],
          features: [],
        }
        writeFileSync(roadmapPath, JSON.stringify(template, null, 2) + "\n", "utf-8")

        // Generate minimal .md files (only if they don't already exist)
        const generateIfMissing = (file: string, content: string) => {
          if (!existsSync(file)) writeFileSync(file, content, "utf-8")
        }
        const roadmapMd = join(docsDir, "ROADMAP.md")
        const changelogMd = join(docsDir, "CHANGELOG.md")
        const genNotice = "> generated from docs/roadmap.json — do not edit directly. Run `nocowboy roadmap generate`.\n\n"

        generateIfMissing(roadmapMd, `# ROADMAP.md\n${genNotice}_No features planned yet. Add them to \`docs/roadmap.json\`._\n`)
        generateIfMissing(changelogMd, `# CHANGELOG.md\n${genNotice}_No releases yet._\n`)
        // The backlog is a folder of human-written files. Create only its
        // legend on a fresh project; never touch existing files.
        const backlogReadme = join(docsDir, "backlog", "README.md")
        mkdirSync(join(docsDir, "backlog"), { recursive: true })
        generateIfMissing(
          backlogReadme,
          [
            "# Backlog",
            "",
            "One markdown file per idea. This folder is human-owned input.",
            "",
            "- `docs/backlog/<name>.md` — waiting to be imported into `docs/roadmap.json`",
            "- `docs/backlog/working/` — imported, feature not done yet (managed by the harness)",
            "- `docs/backlog/finished/` — the feature is done/abandoned (managed by the harness)",
            "",
            "Run `nocowboy roadmap import` (or the import icon in the TUI) to plan the inbox.",
            "",
          ].join("\n"),
        )
      }
    }
  } catch {
    // Silent fail — auto-init is best-effort
  }

  const app = await import("./app")
  return await app.tui(input)
}

function createWorkerFetch(client: RpcClient): typeof fetch {
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    fdMark("main:fetch:enter")
    const request = new Request(input, init)
    const body = request.body ? await request.text() : undefined
    const result = await client.call("fetch", {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body,
    })
    const response = new Response(result.body, {
      status: result.status,
      headers: result.headers,
    })
    fdMark("main:fetch:exit")
    return response
  }
  return fn as typeof fetch
}

function createEventSource(client: RpcClient): EventSource {
  return {
    subscribe: async (handler) => {
      return client.on<GlobalEvent>("global.event", (e) => {
        fdMark("main:event:enter")
        handler(e)
        fdMark("main:event:exit")
      })
    },
  }
}

async function target() {
  if (typeof NOCOWBOY_WORKER_PATH !== "undefined") return NOCOWBOY_WORKER_PATH
  // Source runs keep thread.ts next to worker.ts. Bundled dist runs may place
  // the thread chunk at the dist root, so probe the feature path as well.
  for (const candidate of ["./worker.ts", "./worker.js", "./nocowboy/cli/cmd/tui/worker.js"]) {
    const url = new URL(candidate, import.meta.url)
    if (await Filesystem.exists(fileURLToPath(url))) return url
  }
  return new URL("./worker.ts", import.meta.url)
}

async function input(value?: string) {
  const piped = process.stdin.isTTY ? undefined : await streamText(process.stdin)
  if (!value) return piped
  if (!piped) return value
  return piped + "\n" + value
}

export function resolveThreadDirectory(project?: string, envPWD = process.env.PWD, cwd = process.cwd()) {
  const dev = process.env.NOCOWBOY_DEV_CWD
  const real = Filesystem.resolve(cwd)
  const root = dev
    ? Filesystem.resolve(dev)
    : envPWD && Filesystem.resolve(envPWD) === real
      ? Filesystem.resolve(envPWD)
      : real
  if (project) return Filesystem.resolve(path.isAbsolute(project) ? project : path.join(root, project))
  return dev ? root : real
}

export const TuiThreadCommand = cmd({
  command: "$0 [project]",
  describe: "start nocowboy tui",
  builder: (yargs) =>
    withNetworkOptions(yargs)
      .positional("project", {
        type: "string",
        describe: "path to start nocowboy in",
      })
      .option("model", {
        type: "string",
        alias: ["m"],
        describe: "model to use in the format of provider/model",
      })
      .option("continue", {
        alias: ["c"],
        describe: "continue the last session",
        type: "boolean",
      })
      .option("session", {
        alias: ["s"],
        type: "string",
        describe: "session id to continue",
      })
      .option("fork", {
        type: "boolean",
        describe: "fork the session when continuing (use with --continue or --session)",
      })
      .option("cloud-fork", {
        type: "boolean",
        describe: "fetch session from cloud and continue locally (use with --session)",
      })
      .option("prompt", {
        type: "string",
        describe: "prompt to use",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      }),
  handler: async (args) => {
    // Keep ENABLE_PROCESSED_INPUT cleared even if other code flips it.
    // (Important when running under `bun run` wrappers on Windows.)
    const unguard = win32InstallCtrlCGuard()
    const shutdown = {
      pending: undefined as Promise<void> | undefined,
      exiting: false,
    }
    try {
      // Must be the very first thing — disables CTRL_C_EVENT before any Worker
      // spawn or async work so the OS cannot kill the process group.
      win32DisableProcessedInput()

      if (args.fork && !args.continue && !args.session) {
        UI.error("--fork requires --continue or --session")
        process.exitCode = 1
        return
      }
      const cloudForkError = validateCloudFork(args)
      if (cloudForkError) {
        UI.error(cloudForkError)
        process.exitCode = 1
        return
      }

      // Resolve relative --project paths from PWD, then use the real cwd after
      // chdir so the thread and worker share the same directory key.
      const next = resolveThreadDirectory(args.project)
      const file = await target()
      try {
        process.chdir(next)
      } catch {
        UI.error(t("session.chdirFailed") + next)
        return
      }
      const cwd = Filesystem.resolve(process.cwd())

      const env = sanitizedProcessEnv({
        [KILO_PROCESS_ROLE]: "worker",
        [KILO_RUN_ID]: ensureRunID(),
        NOCOWBOY_BACKGROUND_PROCESS_PORTS: "true",
      })

      fdMark("thread:before-worker")
      const worker = new Worker(file, {
        env,
      })
      fdMark("thread:after-worker")
      worker.onerror = (e) => {
        Log.Default.error("thread error", {
          message: e.message,
          filename: e.filename,
          lineno: e.lineno,
          colno: e.colno,
          error: e.error,
        })
      }

      const client = Rpc.client<typeof rpc>(worker)
      const error = (e: unknown) => {
        Log.Default.error("process error", { error: errorMessage(e) })
      }
      const reload = () => {
        client.call("reload", undefined).catch((err) => {
          Log.Default.warn("worker reload failed", {
            error: errorMessage(err),
          })
        })
      }
      // Memory relief is its own signal: SIGUSR2 reloads the worker, and doing
      // that under memory pressure was the 2026-11-13 crash. SIGUSR1 only
      // releases caches.
      const relieve = () => {
        client.call("relieve", undefined).catch((err) => {
          Log.Default.warn("worker memory relief failed", {
            error: errorMessage(err),
          })
        })
      }
      process.on("uncaughtException", error)
      process.on("unhandledRejection", error)
      process.on("SIGUSR2", reload)
      process.on("SIGUSR1", relieve)

      let stopped = false
      const stop = async () => {
        if (stopped) return
        stopped = true
        process.off("uncaughtException", error)
        process.off("unhandledRejection", error)
        process.off("SIGUSR2", reload)
        process.off("SIGUSR1", relieve)
        await withTimeout(client.call("shutdown", undefined), 5000).catch((error) => {
          Log.Default.warn("worker shutdown failed", {
            error: errorMessage(error),
          })
        })
        worker.terminate()
      }
      // The worker's postMessage for the RPC result may never be delivered
      // after shutdown because the worker's event loop drains. Send the
      // shutdown request without awaiting the response, wait for the worker
      // to exit naturally or force-terminate after a timeout.
      // Guard against multiple invocations (SIGHUP + SIGTERM + onExit).
      const shutdownAndExit = (input: { reason: string; code: number; signal?: NodeJS.Signals }) => {
        if (shutdown.exiting) return
        shutdown.exiting = true
        // The launcher restarts this instance as `nocowboy --continue`; the
        // signal is the last moment to record which session THIS tab owned, so
        // two tabs cannot converge on one session after a restart.
        LastSession.flush()
        Log.Default.info("shutting down tui thread", {
          reason: input.reason,
          signal: input.signal,
          code: input.code,
          pid: process.pid,
          ppid: process.ppid,
        })
        stop()
          .catch((err) => {
            Log.Default.error("failed to terminate worker during shutdown", {
              reason: input.reason,
              signal: input.signal,
              error: err,
            })
          })
          .finally(async () => {
            // The reason line above is written by an async stream; exiting
            // without draining loses it and leaves no way to tell WHY the TUI
            // went away. Bounded: a wedged stream never blocks the exit.
            await Log.drain().catch(() => undefined)
            unguard?.()
            process.exit(input.code)
          })
      }
      process.once("SIGHUP", () => shutdownAndExit({ reason: "signal", signal: "SIGHUP", code: 129 }))
      process.once("SIGTERM", () => shutdownAndExit({ reason: "signal", signal: "SIGTERM", code: 143 }))
      // Ctrl-C outside the TUI's raw mode (a frozen harness, a non-interactive
      // pty, `kill -INT`) must take the same shutdown path as SIGTERM. Without
      // this handler the default disposition killed the process before the
      // worker's `shutdown` RPC ran, and every detached child it owned — audit
      // verifiers, background commands, worktree runner groups — stayed alive.
      process.once("SIGINT", () => shutdownAndExit({ reason: "signal", signal: "SIGINT", code: 130 }))
      // In some terminal/tab-close paths the parent shell is terminated without
      // forwarding a signal to this process, leaving the TUI orphaned. Detect
      // parent PID re-parenting and exit explicitly.
      const parent = process.ppid
      const orphanWatch = setInterval(() => {
        const orphaned = (() => {
          if (process.ppid !== parent) return true
          if (parent === 1) return false
          try {
            process.kill(parent, 0)
            return false
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code
            if (code !== "ESRCH") {
              Log.Default.debug("parent liveness check failed", {
                parent,
                code,
                error: err,
              })
              return false
            }
            Log.Default.debug("detected dead parent process", {
              parent,
              error: err,
            })
            return true
          }
        })()
        if (!orphaned) return
        shutdownAndExit({ reason: "parent-exit", code: 0 })
      }, 1000)
      orphanWatch.unref()

      const prompt = await input(args.prompt)
      const config = await TuiConfig.get()

      const network = resolveNetworkOptionsNoConfig(args)
      const external =
        process.argv.includes("--port") ||
        process.argv.includes("--hostname") ||
        process.argv.includes("--mdns") ||
        network.mdns ||
        network.port !== 0 ||
        network.hostname !== "127.0.0.1"

      const transport = external
        ? {
            url: (await client.call("server", network)).url,
            fetch: undefined,
            events: undefined,
          }
        : {
            url: "http://kilo.internal",
            fetch: createWorkerFetch(client),
            events: createEventSource(client),
          }

      const clientHeaders = { [ClientId.HEADER]: ClientId.instance() }
      try {
        await validateSession({
          url: transport.url,
          sessionID: args.session,
          directory: cwd,
          fetch: transport.fetch,
          headers: clientHeaders,
        })
      } catch (error) {
        UI.error(errorMessage(error))
        process.exitCode = 1
        return
      }

      setTimeout(() => {
        client.call("checkUpgrade", { directory: cwd }).catch(() => {})
      }, 1000).unref?.()

      try {
        if (args.cloudFork && args.session) {
          UI.println("Importing session from cloud...")
          const sdk = createNocowboyClient({
            baseUrl: transport.url,
            fetch: transport.fetch,
            directory: cwd,
            headers: clientHeaders,
          })
          const id = await importCloudSession(sdk, args.session).catch(() => undefined)
          if (!id) {
            UI.error("Failed to import session from cloud")
            shutdownAndExit({ reason: "cloud-fork-failed", code: 1 })
            return
          }
          args.session = id
          args.cloudFork = false
        }

        await start({
          url: transport.url,
          async onSnapshot() {
            const tui = writeHeapSnapshot("tui.heapsnapshot")
            const server = await client.call("snapshot", undefined)
            return [tui, server]
          },
          config,
          directory: cwd,
          fetch: transport.fetch,
          events: transport.events,
          headers: clientHeaders,
          args: {
            continue: args.continue,
            sessionID: args.session,
            agent: args.agent,
            model: args.model,
            prompt,
            fork: args.fork,
          },
        })
      } finally {
        await stop()
      }
    } finally {
      unguard?.()
    }
    if (shutdown.exiting) return
    process.exit(0)
  },
})
