import { cmd } from "./cmd"
import { effectCmd, fail } from "../effect-cmd"
import { Cause, Effect } from "effect"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import * as prompts from "@clack/prompts"
import { UI } from "../ui"
import { MCP } from "../../mcp"
import { McpAuth } from "../../mcp/auth"
import { McpOAuthProvider } from "../../mcp/oauth-provider"
import { Config } from "@/config/config"
import { ConfigMCP } from "../../config/mcp"
import { InstanceRef } from "@/effect/instance-ref"
import { Installation } from "../../installation"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import path from "path"
import { Global } from "@nocowboy/core/global"
import { modify, applyEdits } from "jsonc-parser"
import { KilocodeMcpConfig } from "@/nocowboy/cli/cmd/mcp"
import { McpLifecycle, mcpDir } from "@/nocowboy/mcp/lifecycle"
import { formatReport, runMcpAudit } from "@/nocowboy/mcp/audit"
import { mcpServerPort } from "@/nocowboy/mcp/ports"
import { McpProxy } from "@/nocowboy/mcp/proxy"
import { Launcher } from "@/nocowboy/mcp/launcher"
import { spawn } from "node:child_process"
import { Filesystem } from "@/util/filesystem"
import { Bus } from "../../bus"

function getAuthStatusIcon(status: MCP.AuthStatus): string {
  switch (status) {
    case "authenticated":
      return "✓"
    case "expired":
      return "⚠"
    case "not_authenticated":
      return "✗"
  }
}

function getAuthStatusText(status: MCP.AuthStatus): string {
  switch (status) {
    case "authenticated":
      return "authenticated"
    case "expired":
      return "expired"
    case "not_authenticated":
      return "not authenticated"
  }
}

type McpEntry = NonNullable<Config.Info["mcp"]>[string]

type McpConfigured = ConfigMCP.Info
function isMcpConfigured(config: McpEntry): config is McpConfigured {
  return typeof config === "object" && config !== null && "type" in config
}

type McpRemote = Extract<McpConfigured, { type: "remote" }>
function isMcpRemote(config: McpEntry): config is McpRemote {
  return isMcpConfigured(config) && config.type === "remote"
}

function configuredServers(config: Config.Info) {
  return Object.entries(config.mcp ?? {}).filter((entry): entry is [string, McpConfigured] => isMcpConfigured(entry[1]))
}

function oauthServers(config: Config.Info) {
  return configuredServers(config).filter(
    (entry): entry is [string, McpRemote] => isMcpRemote(entry[1]) && entry[1].oauth !== false,
  )
}

function listState() {
  return Effect.gen(function* () {
    const cfg = yield* Config.Service
    const mcp = yield* MCP.Service
    const config = yield* cfg.get()
    const statuses = yield* mcp.status()
    const stored = yield* Effect.all(
      Object.fromEntries(configuredServers(config).map(([name]) => [name, mcp.hasStoredTokens(name)])),
      { concurrency: "unbounded" },
    )
    return { config, statuses, stored }
  })
}

function authState() {
  return Effect.gen(function* () {
    const cfg = yield* Config.Service
    const mcp = yield* MCP.Service
    const config = yield* cfg.get()
    const auth = yield* Effect.all(
      Object.fromEntries(oauthServers(config).map(([name]) => [name, mcp.getAuthStatus(name)])),
      { concurrency: "unbounded" },
    )
    return { config, auth }
  })
}

export const McpCommand = cmd({
  command: "mcp",
  describe: "manage MCP (Model Context Protocol) servers",
  builder: (yargs) =>
    yargs
      .command(McpAddCommand)
      .command(McpListCommand)
      .command(McpAuditCommand)
      .command(McpAuthCommand)
      .command(McpLogoutCommand)
      .command(McpInstallCommand)
      .command(McpDebugCommand)
      .command(McpStartCommand)
      .command(McpStopCommand)
      .command(McpStatusCommand)
      .command(McpLogsCommand)
      .command(McpProxyCommand)
      .command(McpRemoveCommand)
      .demandCommand(),
  async handler() {},
})

export const McpListCommand = effectCmd({
  command: "list",
  aliases: ["ls"],
  describe: "list MCP servers and their status",
  handler: Effect.fn("Cli.mcp.list")(function* () {
    UI.empty()
    prompts.intro("MCP Servers")

    const { config, statuses, stored } = yield* listState()
    const servers = configuredServers(config)

    if (servers.length === 0) {
      prompts.log.warn("No MCP servers configured")
      prompts.outro("Add servers with: kilo mcp add")
      return
    }

    for (const [name, serverConfig] of servers) {
      const status = statuses[name]
      const hasOAuth = isMcpRemote(serverConfig) && !!serverConfig.oauth
      const hasStoredTokens = stored[name]

      let statusIcon: string
      let statusText: string
      let hint = ""

      if (!status) {
        statusIcon = "○"
        statusText = "not initialized"
      } else if (status.status === "connected") {
        statusIcon = "✓"
        statusText = "connected"
        if (hasOAuth && hasStoredTokens) {
          hint = " (OAuth)"
        }
      } else if (status.status === "disabled") {
        statusIcon = "○"
        statusText = "disabled"
      } else if (status.status === "needs_auth") {
        statusIcon = "⚠"
        statusText = "needs authentication"
      } else if (status.status === "needs_client_registration") {
        statusIcon = "✗"
        statusText = "needs client registration"
        hint = "\n    " + status.error
      } else {
        statusIcon = "✗"
        statusText = "failed"
        hint = "\n    " + status.error
      }

      const typeHint = serverConfig.type === "remote" ? serverConfig.url : serverConfig.command.join(" ")
      prompts.log.info(
        `${statusIcon} ${name} ${UI.Style.TEXT_DIM}${statusText}${hint}\n    ${UI.Style.TEXT_DIM}${typeHint}`,
      )
    }

    prompts.outro(`${servers.length} server(s)`)
  }),
})

export const McpAuditCommand = effectCmd({
  command: "audit",
  describe: "validate MCP configs: launch paths, installed packages, retired servers, enabled startup",
  instance: false,
  builder: (yargs) =>
    yargs
      .option("json", { describe: "print the report as JSON", type: "boolean", default: false })
      .option("start", { describe: "start enabled servers and verify an MCP handshake", type: "boolean", default: false })
      .option("fix", {
        describe: "remove dead declarations (retired servers, missing launch paths)",
        type: "boolean",
        default: false,
      })
      .option("config", { describe: "extra config file to audit", type: "string", array: true }),
  handler: Effect.fn("Cli.mcp.audit")(function* (args) {
    // Every surface a server can be declared on: the project configs, the user's
    // global config, and the launcher's launch.json. `runMcpAudit` reads them as
    // text, so a broken config is reported instead of crashing the command.
    const result = yield* Effect.promise(() =>
      runMcpAudit({
        root: process.cwd(),
        configs: args.config,
        userConfigDir: Global.Path.config,
        launchFile: path.join(mcpDir(), "launch.json"),
        start: args.start,
        fix: args.fix,
      }),
    )

    if (args.json) {
      yield* Effect.sync(() =>
        console.log(JSON.stringify({ files: result.files, removed: result.removed, report: result.report }, null, 2)),
      )
    } else {
      if (result.removed.length > 0) {
        yield* Effect.sync(() => {
          console.log(`Removed ${result.removed.length} dead declaration(s):`)
          for (const removal of result.removed) {
            console.log(`  - ${removal.name} (${removal.source}) — ${removal.reason}`)
          }
          if (result.backups.length > 0) console.log(`Backups: ${result.backups.join(", ")}`)
        })
      }
      yield* Effect.sync(() => console.log(formatReport(result.report)))
    }

    if (!result.report.ok) yield* fail(`MCP audit found ${result.report.findings.length} finding(s)`, 1)
  }),
})

export const McpAuthCommand = effectCmd({
  command: "auth [name]",
  describe: "authenticate with an OAuth-enabled MCP server",
  builder: (yargs) =>
    yargs
      .positional("name", {
        describe: "name of the MCP server",
        type: "string",
      })
      .command(McpAuthListCommand),
  handler: Effect.fn("Cli.mcp.auth")(function* (args) {
    UI.empty()
    prompts.intro("MCP OAuth Authentication")

    const { config, auth } = yield* authState()
    const mcpServers = config.mcp ?? {}
    const servers = oauthServers(config)

    if (servers.length === 0) {
      prompts.log.warn("No OAuth-capable MCP servers configured")
      prompts.log.info("Remote MCP servers support OAuth by default. Add a remote server in nocowboy.json:")
      prompts.log.info(`
  "mcp": {
    "my-server": {
      "type": "remote",
      "url": "https://example.com/mcp"
    }
  }`)
      prompts.outro("Done")
      return
    }

    let serverName = args.name
    if (!serverName) {
      // Build options with auth status
      const options = servers.map(([name, cfg]) => {
        const authStatus = auth[name]
        const icon = getAuthStatusIcon(authStatus)
        const statusText = getAuthStatusText(authStatus)
        const url = cfg.url
        return {
          label: `${icon} ${name} (${statusText})`,
          value: name,
          hint: url,
        }
      })

      const selected = yield* Effect.promise(() =>
        prompts.select({
          message: "Select MCP server to authenticate",
          options,
        }),
      )
      if (prompts.isCancel(selected)) throw new UI.CancelledError()
      serverName = selected
    }

    const serverConfig = mcpServers[serverName]
    if (!serverConfig) {
      prompts.log.error(`MCP server not found: ${serverName}`)
      prompts.outro("Done")
      return
    }

    if (!isMcpRemote(serverConfig) || serverConfig.oauth === false) {
      prompts.log.error(`MCP server ${serverName} is not an OAuth-capable remote server`)
      prompts.outro("Done")
      return
    }

    // Check if already authenticated
    const authStatus = auth[serverName] ?? (yield* MCP.Service.use((mcp) => mcp.getAuthStatus(serverName)))
    if (authStatus === "authenticated") {
      const confirm = yield* Effect.promise(() =>
        prompts.confirm({
          message: `${serverName} already has valid credentials. Re-authenticate?`,
        }),
      )
      if (prompts.isCancel(confirm) || !confirm) {
        prompts.outro("Cancelled")
        return
      }
    } else if (authStatus === "expired") {
      prompts.log.warn(`${serverName} has expired credentials. Re-authenticating...`)
    }

    const spinner = prompts.spinner()
    spinner.start("Starting OAuth flow...")

    // Subscribe to browser open failure events to show URL for manual opening
    const unsubscribe = Bus.subscribe(MCP.BrowserOpenFailed, (evt) => {
      if (evt.properties.mcpName === serverName) {
        spinner.stop("Could not open browser automatically")
        prompts.log.warn("Please open this URL in your browser to authenticate:")
        prompts.log.info(evt.properties.url)
        spinner.start("Waiting for authorization...")
      }
    })

    yield* MCP.Service.use((mcp) => mcp.authenticate(serverName)).pipe(
      Effect.tap((status) =>
        Effect.sync(() => {
          if (status.status === "connected") {
            spinner.stop("Authentication successful!")
          } else if (status.status === "needs_client_registration") {
            spinner.stop("Authentication failed", 1)
            prompts.log.error(status.error)
            prompts.log.info("Add clientId to your MCP server config:")
            prompts.log.info(`
  "mcp": {
    "${serverName}": {
      "type": "remote",
      "url": "${serverConfig.url}",
      "oauth": {
        "clientId": "your-client-id",
        "clientSecret": "your-client-secret"
      }
    }
  }`)
          } else if (status.status === "failed") {
            spinner.stop("Authentication failed", 1)
            prompts.log.error(status.error)
          } else {
            spinner.stop("Unexpected status: " + status.status, 1)
          }
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          spinner.stop("Authentication failed", 1)
          const error = Cause.squash(cause)
          prompts.log.error(error instanceof Error ? error.message : String(error))
        }),
      ),
      Effect.ensuring(Effect.sync(() => unsubscribe())),
    )

    prompts.outro("Done")
  }),
})

export const McpAuthListCommand = effectCmd({
  command: "list",
  aliases: ["ls"],
  describe: "list OAuth-capable MCP servers and their auth status",
  handler: Effect.fn("Cli.mcp.auth.list")(function* () {
    UI.empty()
    prompts.intro("MCP OAuth Status")

    const { config, auth } = yield* authState()
    const servers = oauthServers(config)

    if (servers.length === 0) {
      prompts.log.warn("No OAuth-capable MCP servers configured")
      prompts.outro("Done")
      return
    }

    for (const [name, serverConfig] of servers) {
      const authStatus = auth[name]
      const icon = getAuthStatusIcon(authStatus)
      const statusText = getAuthStatusText(authStatus)
      const url = serverConfig.url

      prompts.log.info(`${icon} ${name} ${UI.Style.TEXT_DIM}${statusText}\n    ${UI.Style.TEXT_DIM}${url}`)
    }

    prompts.outro(`${servers.length} OAuth-capable server(s)`)
  }),
})

export const McpLogoutCommand = effectCmd({
  command: "logout [name]",
  describe: "remove OAuth credentials for an MCP server",
  builder: (yargs) =>
    yargs.positional("name", {
      describe: "name of the MCP server",
      type: "string",
    }),
  handler: Effect.fn("Cli.mcp.logout")(function* (args) {
    UI.empty()
    prompts.intro("MCP OAuth Logout")

    const credentials = yield* McpAuth.Service.use((auth) => auth.all())
    const serverNames = Object.keys(credentials)

    if (serverNames.length === 0) {
      prompts.log.warn("No MCP OAuth credentials stored")
      prompts.outro("Done")
      return
    }

    let serverName = args.name
    if (!serverName) {
      const selected = yield* Effect.promise(() =>
        prompts.select({
          message: "Select MCP server to logout",
          options: serverNames.map((name) => {
            const entry = credentials[name]
            const hasTokens = !!entry.tokens
            const hasClient = !!entry.clientInfo
            let hint = ""
            if (hasTokens && hasClient) hint = "tokens + client"
            else if (hasTokens) hint = "tokens"
            else if (hasClient) hint = "client registration"
            return {
              label: name,
              value: name,
              hint,
            }
          }),
        }),
      )
      if (prompts.isCancel(selected)) throw new UI.CancelledError()
      serverName = selected
    }

    if (!credentials[serverName]) {
      prompts.log.error(`No credentials found for: ${serverName}`)
      prompts.outro("Done")
      return
    }

    yield* MCP.Service.use((mcp) => mcp.removeAuth(serverName))
    prompts.log.success(`Removed OAuth credentials for ${serverName}`)
    prompts.outro("Done")
  }),
})

async function resolveConfigPath(baseDir: string, global = false) {
  // Check for existing config files (prefer .jsonc over .json, check .nocowboy/ and .opencode/ subdirectory too)
  const candidates = [
    path.join(baseDir, "nocowboy.json"),
    path.join(baseDir, "nocowboy.jsonc"),
    path.join(baseDir, "opencode.json"),
    path.join(baseDir, "opencode.jsonc"),
  ]

  if (!global) {
    candidates.push(
      path.join(baseDir, ".nocowboy", "nocowboy.json"),
      path.join(baseDir, ".nocowboy", "nocowboy.jsonc"),
      path.join(baseDir, ".nocowboy", "opencode.json"),
      path.join(baseDir, ".nocowboy", "opencode.jsonc"),
      path.join(baseDir, ".opencode", "opencode.json"),
      path.join(baseDir, ".opencode", "opencode.jsonc"),
    )
  }

  for (const candidate of candidates) {
    if (await Filesystem.exists(candidate)) {
      return candidate
    }
  }

  // Default to nocowboy.json if none exist
  return path.join(baseDir, "nocowboy.json")
}

async function addMcpToConfig(name: string, mcpConfig: ConfigMCP.Info, configPath: string) {
  let text = "{}"
  if (await Filesystem.exists(configPath)) {
    text = await Filesystem.readText(configPath)
  }

  // Use jsonc-parser to modify while preserving comments
  const edits = modify(text, ["mcp", name], mcpConfig, {
    formattingOptions: { tabSize: 2, insertSpaces: true },
  })
  const result = KilocodeMcpConfig.format(configPath, applyEdits(text, edits))

  await Filesystem.write(configPath, result)

  return configPath
}

export const McpAddCommand = effectCmd({
  command: "add",
  describe: "add an MCP server",
  handler: Effect.fn("Cli.mcp.add")(function* () {
    const maybeCtx = yield* InstanceRef
    if (!maybeCtx) return yield* Effect.die("InstanceRef not provided")
    const ctx = maybeCtx
    yield* Effect.promise(async () => {
      UI.empty()
      prompts.intro("Add MCP server")

      const project = ctx.project

      // Resolve config paths eagerly for hints
      const [projectConfigPath, globalConfigPath] = await Promise.all([
        resolveConfigPath(ctx.worktree),
        resolveConfigPath(Global.Path.config, true),
      ])

      // Determine scope
      let configPath = globalConfigPath
      if (project.vcs === "git") {
        const scopeResult = await prompts.select({
          message: "Location",
          options: [
            {
              label: "Current project",
              value: projectConfigPath,
              hint: projectConfigPath,
            },
            {
              label: "Global",
              value: globalConfigPath,
              hint: globalConfigPath,
            },
          ],
        })
        if (prompts.isCancel(scopeResult)) throw new UI.CancelledError()
        configPath = scopeResult
      }

      const name = await prompts.text({
        message: "Enter MCP server name",
        validate: (x) => (x && x.length > 0 ? undefined : "Required"),
      })
      if (prompts.isCancel(name)) throw new UI.CancelledError()

      const type = await prompts.select({
        message: "Select MCP server type",
        options: [
          {
            label: "Local",
            value: "local",
            hint: "Run a local command",
          },
          {
            label: "Remote",
            value: "remote",
            hint: "Connect to a remote URL",
          },
        ],
      })
      if (prompts.isCancel(type)) throw new UI.CancelledError()

      if (type === "local") {
        const command = await prompts.text({
          message: "Enter command to run",
          placeholder: "e.g., kilo x @modelcontextprotocol/server-filesystem",
          validate: (x) => (x && x.length > 0 ? undefined : "Required"),
        })
        if (prompts.isCancel(command)) throw new UI.CancelledError()

        const mcpConfig: ConfigMCP.Info = {
          type: "local",
          command: command.split(" "),
        }

        await addMcpToConfig(name, mcpConfig, configPath)
        await Launcher.save(name, command)
        prompts.log.success(`MCP server "${name}" added to ${configPath}`)
        prompts.outro("MCP server added successfully")
        return
      }

      if (type === "remote") {
        const url = await prompts.text({
          message: "Enter MCP server URL",
          placeholder: "e.g., https://example.com/mcp",
          validate: (x) => {
            if (!x) return "Required"
            if (x.length === 0) return "Required"
            const isValid = URL.canParse(x)
            return isValid ? undefined : "Invalid URL"
          },
        })
        if (prompts.isCancel(url)) throw new UI.CancelledError()

        const useOAuth = await prompts.confirm({
          message: "Does this server require OAuth authentication?",
          initialValue: false,
        })
        if (prompts.isCancel(useOAuth)) throw new UI.CancelledError()

        let mcpConfig: ConfigMCP.Info

        if (useOAuth) {
          const hasClientId = await prompts.confirm({
            message: "Do you have a pre-registered client ID?",
            initialValue: false,
          })
          if (prompts.isCancel(hasClientId)) throw new UI.CancelledError()

          if (hasClientId) {
            const clientId = await prompts.text({
              message: "Enter client ID",
              validate: (x) => (x && x.length > 0 ? undefined : "Required"),
            })
            if (prompts.isCancel(clientId)) throw new UI.CancelledError()

            const hasSecret = await prompts.confirm({
              message: "Do you have a client secret?",
              initialValue: false,
            })
            if (prompts.isCancel(hasSecret)) throw new UI.CancelledError()

            let clientSecret: string | undefined
            if (hasSecret) {
              const secret = await prompts.password({
                message: "Enter client secret",
              })
              if (prompts.isCancel(secret)) throw new UI.CancelledError()
              clientSecret = secret
            }

            mcpConfig = {
              type: "remote",
              url,
              oauth: {
                clientId,
                ...(clientSecret && { clientSecret }),
              },
            }
          } else {
            mcpConfig = {
              type: "remote",
              url,
              oauth: {},
            }
          }
        } else {
          mcpConfig = {
            type: "remote",
            url,
          }
        }

        await addMcpToConfig(name, mcpConfig, configPath)
        prompts.log.success(`MCP server "${name}" added to ${configPath}`)
      }

      prompts.outro("MCP server added successfully")
    })
  }),
})

export const McpDebugCommand = effectCmd({
  command: "debug <name>",
  describe: "debug OAuth connection for an MCP server",
  builder: (yargs) =>
    yargs.positional("name", {
      describe: "name of the MCP server",
      type: "string",
      demandOption: true,
    }),
  handler: Effect.fn("Cli.mcp.debug")(function* (args) {
    const config = yield* Config.Service.use((cfg) => cfg.get())
    const mcp = yield* MCP.Service
    const auth = yield* McpAuth.Service
    yield* Effect.promise(async () => {
      UI.empty()
      prompts.intro("MCP OAuth Debug")

      const mcpServers = config.mcp ?? {}
      const serverName = args.name

      const serverConfig = mcpServers[serverName]
      if (!serverConfig) {
        prompts.log.error(`MCP server not found: ${serverName}`)
        prompts.outro("Done")
        return
      }

      if (!isMcpRemote(serverConfig)) {
        prompts.log.error(`MCP server ${serverName} is not a remote server`)
        prompts.outro("Done")
        return
      }

      if (serverConfig.oauth === false) {
        prompts.log.warn(`MCP server ${serverName} has OAuth explicitly disabled`)
        prompts.outro("Done")
        return
      }

      prompts.log.info(`Server: ${serverName}`)
      prompts.log.info(`URL: ${serverConfig.url}`)

      // Check stored auth status — services already in hand, run inline.
      const { authStatus, entry } = await Effect.runPromise(
        Effect.all({
          authStatus: mcp.getAuthStatus(serverName),
          entry: auth.get(serverName),
        }),
      )
      prompts.log.info(`Auth status: ${getAuthStatusIcon(authStatus)} ${getAuthStatusText(authStatus)}`)

      if (entry?.tokens) {
        prompts.log.info(`  Access token: ${entry.tokens.accessToken.substring(0, 20)}...`)
        if (entry.tokens.expiresAt) {
          const expiresDate = new Date(entry.tokens.expiresAt * 1000)
          const isExpired = entry.tokens.expiresAt < Date.now() / 1000
          prompts.log.info(`  Expires: ${expiresDate.toISOString()} ${isExpired ? "(EXPIRED)" : ""}`)
        }
        if (entry.tokens.refreshToken) {
          prompts.log.info(`  Refresh token: present`)
        }
      }
      if (entry?.clientInfo) {
        prompts.log.info(`  Client ID: ${entry.clientInfo.clientId}`)
        if (entry.clientInfo.clientSecretExpiresAt) {
          const expiresDate = new Date(entry.clientInfo.clientSecretExpiresAt * 1000)
          prompts.log.info(`  Client secret expires: ${expiresDate.toISOString()}`)
        }
      }

      const spinner = prompts.spinner()
      spinner.start("Testing connection...")

      // Test basic HTTP connectivity first
      try {
        const response = await fetch(serverConfig.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "kilo-debug", version: InstallationVersion },
            },
            id: 1,
          }),
        })

        spinner.stop(`HTTP response: ${response.status} ${response.statusText}`)

        // Check for WWW-Authenticate header
        const wwwAuth = response.headers.get("www-authenticate")
        if (wwwAuth) {
          prompts.log.info(`WWW-Authenticate: ${wwwAuth}`)
        }

        if (response.status === 401) {
          prompts.log.warn("Server returned 401 Unauthorized")

          // Try to discover OAuth metadata
          const oauthConfig = typeof serverConfig.oauth === "object" ? serverConfig.oauth : undefined
          const authProvider = new McpOAuthProvider(
            serverName,
            serverConfig.url,
            {
              clientId: oauthConfig?.clientId,
              clientSecret: oauthConfig?.clientSecret,
              scope: oauthConfig?.scope,
              redirectUri: oauthConfig?.redirectUri,
            },
            {
              onRedirect: async () => {},
            },
            auth,
          )

          prompts.log.info("Testing OAuth flow (without completing authorization)...")

          // Try creating transport with auth provider to trigger discovery
          const transport = new StreamableHTTPClientTransport(new URL(serverConfig.url), {
            authProvider,
          })

          try {
            const client = new Client({
              name: "kilo-debug",
              version: InstallationVersion,
            })
            await client.connect(transport)
            prompts.log.success("Connection successful (already authenticated)")
            await client.close()
          } catch (error) {
            if (error instanceof UnauthorizedError) {
              prompts.log.info(`OAuth flow triggered: ${error.message}`)

              // Check if dynamic registration would be attempted
              const clientInfo = await authProvider.clientInformation()
              if (clientInfo) {
                prompts.log.info(`Client ID available: ${clientInfo.client_id}`)
              } else {
                prompts.log.info("No client ID - dynamic registration will be attempted")
              }
            } else {
              prompts.log.error(`Connection error: ${error instanceof Error ? error.message : String(error)}`)
            }
          }
        } else if (response.status >= 200 && response.status < 300) {
          prompts.log.success("Server responded successfully (no auth required or already authenticated)")
          const body = await response.text()
          try {
            const json = JSON.parse(body)
            if (json.result?.serverInfo) {
              prompts.log.info(`Server info: ${JSON.stringify(json.result.serverInfo)}`)
            }
          } catch {
            // Not JSON, ignore
          }
        } else {
          prompts.log.warn(`Unexpected status: ${response.status}`)
          const body = await response.text().catch(() => "")
          if (body) {
            prompts.log.info(`Response body: ${body.substring(0, 500)}`)
          }
        }
      } catch (error) {
        spinner.stop("Connection failed", 1)
        prompts.log.error(`Error: ${error instanceof Error ? error.message : String(error)}`)
      }

      prompts.outro("Debug complete")
    })
  }),
})

interface McpProcInfo {
  name: string
  pid: number | null
  running: boolean
  port: number
  url: string
}

async function showMcpStatus(results: McpProcInfo[]): Promise<void> {
  for (const r of results) {
    if (r.running) {
      prompts.log.info(`✓ ${r.name} running (pid ${r.pid}) — ${r.url}`)
    } else {
      prompts.log.warn(`○ ${r.name} stopped — ${r.url}`)
    }
  }
  prompts.outro(`${results.filter((r) => r.running).length}/${results.length} running`)
}

export const McpInstallCommand = effectCmd({
  command: "install <name>",
  describe: "install and configure a first-party MCP server (@nocowboy/mcp-<name>)",
  builder: (yargs) =>
    yargs.positional("name", { describe: "server name", type: "string", demandOption: true }),
  handler: Effect.fn("Cli.mcp.install")(function* (args) {
    const cmd = yield* Effect.promise(() => Launcher.command(args.name))
    if (!cmd) {
      const confirm = yield* Effect.promise(() =>
        prompts.confirm({
          message: `@nocowboy/mcp-${args.name} not found. Install from npm?`,
          initialValue: true,
        }),
      )
      if (!confirm) { prompts.log.warn(`Run manually: npm install -g @nocowboy/mcp-${args.name}`); return }
      yield* Effect.promise(async () => {
        const cp = spawn("npm", ["install", "-g", `@nocowboy/mcp-${args.name}`], { stdio: "inherit" })
        await new Promise<void>((resolve, reject) => {
          cp.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`npm install exited ${code}`)))
          cp.on("error", reject)
        })
      })
      return
    }
    const globalConfig = yield* Config.Service.use((svc) => svc.getGlobal())
    if (globalConfig.mcp?.[args.name]) {
      prompts.log.warn(`Server "${args.name}" is already configured`)
      return
    }
    const configPath = yield* Effect.promise(() => resolveConfigPath(Global.Path.config, true))
    yield* Effect.promise(async () => {
      const port = 9200 + Object.keys(globalConfig.mcp ?? {}).length
      const url = `http://127.0.0.1:${port}/mcp`
      const mcpConfig: ConfigMCP.Info = { type: "remote", url, enabled: true }
      await addMcpToConfig(args.name, mcpConfig, configPath)
      await Launcher.save(args.name, cmd)
      const r = await McpLifecycle.startOne(args.name, cmd, port)
      prompts.log.success(`"${args.name}" installed and running — ${r.url}`)
    })
  }),
})

export const McpStartCommand = effectCmd({
  command: "start [name]",
  describe: "start MCP server(s) as background processes",
  builder: (yargs) =>
    yargs.positional("name", { describe: "server name (omit to start all)", type: "string" }),
  handler: Effect.fn("Cli.mcp.start")(function* (args) {
    const config = yield* Config.Service.use((cfg) => cfg.get())
    const servers = Object.entries(config.mcp ?? {}).filter(([, s]) => isMcpConfigured(s) && s.enabled !== false)
    // Config order feeds the port fallback — see mcpServerPort.
    const allNames = Object.keys(config.mcp ?? {})

    const names = args.name ? [args.name] : servers.map(([n]) => n)

    yield* Effect.promise(async () => {
      const results: McpProcInfo[] = []
      for (const name of names) {
        const match = servers.find(([n]) => n === name)
        if (!match) { prompts.log.warn(`Server "${name}" not found in config`); continue }
        const [, srv] = match
        // Local servers: use command from config directly (primary source of truth)
        const isLocal = srv && typeof srv === "object" && "type" in srv && srv.type === "local"
        const cmd = isLocal && srv.command?.length
          ? srv.command.map((s: string) => (/\s/.test(s) ? `"${s}"` : s)).join(" ")
          : await Launcher.command(name)
        if (!cmd) { prompts.log.warn(`Skipping "${name}" — no launch command defined`); continue }
        // Reuse the server's configured port (its url is authoritative), not the
        // index in the started subset — `9200 + results.length` bound a single
        // named server to 9200 while clients dialled its configured port.
        const port = mcpServerPort(name, srv, allNames)
        const r = await McpLifecycle.startOne(name, cmd, port)
        results.push(r)
      }
      await showMcpStatus(results)
    })
  }),
})

export const McpStopCommand = effectCmd({
  command: "stop [name]",
  describe: "stop MCP server processes",
  builder: (yargs) =>
    yargs.positional("name", { describe: "server name (omit to stop all)", type: "string" }),
  handler: Effect.fn("Cli.mcp.stop")(function* (args) {
    const config = yield* Config.Service.use((cfg) => cfg.get())
    const locals = Object.entries(config.mcp ?? {}).filter(([, s]) => isMcpConfigured(s) && s.type === "local")

    yield* Effect.promise(async () => {
      if (args.name) {
        await McpLifecycle.stopOne(args.name)
        prompts.log.success(`Stopped ${args.name}`)
      } else {
        for (const [name] of locals) {
          await McpLifecycle.stopOne(name).catch(() => {})
        }
        prompts.log.success("All local MCP servers stopped")
      }
    })
  }),
})

export const McpStatusCommand = effectCmd({
  command: "status [name]",
  describe: "show MCP server status (from config + pidfile)",
  builder: (yargs) =>
    yargs.positional("name", { describe: "server name (omit to show all)", type: "string" }),
  handler: Effect.fn("Cli.mcp.status")(function* (args) {
    const config = yield* Config.Service.use((cfg) => cfg.get())
    const servers = Object.entries(config.mcp ?? {})

    yield* Effect.promise(async () => {
      const results: McpProcInfo[] = []
      // Real state comes from the pid file for every server. A "remote" entry
      // whose url is 127.0.0.1 is still a lifecycle-managed local proxy that
      // init/install wrote; keying off config `type` reported such servers as
      // permanently "stopped" even while their process was running.
      const entryOf = async (name: string, fallbackUrl: string): Promise<McpProcInfo> => {
        const st = await McpLifecycle.status(name)
        return { ...st, url: st.url || fallbackUrl }
      }
      const fallbackUrl = (cfg: (typeof servers)[number][1]) =>
        isMcpConfigured(cfg) && cfg.type === "remote" ? cfg.url : "?"
      if (args.name) {
        const found = servers.find(([n]) => n === args.name)
        if (!found) { prompts.log.warn(`Server "${args.name}" not found`); return }
        const [name, cfg] = found
        results.push(await entryOf(name, fallbackUrl(cfg)))
      } else {
        for (const [name, cfg] of servers) {
          results.push(await entryOf(name, fallbackUrl(cfg)))
        }
      }
      await showMcpStatus(results)
    })
  }),
})

export const McpLogsCommand = cmd({
  command: "logs <name>",
  describe: "show recent MCP server logs",
  builder: (yargs) =>
    yargs
      .positional("name", { describe: "server name", type: "string", demandOption: true })
      .option("lines", { alias: "n", describe: "number of lines", type: "number", default: 20 }),
  async handler(args) {
    const output = await McpLifecycle.logs(args.name, args.lines)
    if (!output) {
      prompts.log.warn(`No logs for ${args.name}`)
      return
    }
    console.log(output)
  },
})

export const McpRemoveCommand = effectCmd({
  command: "remove <name>",
  describe: "remove an MCP server from config and stop it",
  builder: (yargs) =>
    yargs.positional("name", { describe: "server name", type: "string", demandOption: true }),
  handler: Effect.fn("Cli.mcp.remove")(function* (args) {
    const maybeCtx = yield* InstanceRef
    if (!maybeCtx) return yield* Effect.die("InstanceRef not provided")
    const ctx = maybeCtx
    yield* Effect.promise(async () => {
      await McpLifecycle.stopOne(args.name).catch(() => {})
      await Launcher.save(args.name, null).catch(() => {})

      const [projectConfigPath, globalConfigPath] = await Promise.all([
        resolveConfigPath(ctx.worktree),
        resolveConfigPath(Global.Path.config, true),
      ])

      const candidates = [projectConfigPath, globalConfigPath]
      let removed = false
      for (const configPath of candidates) {
        if (!await Filesystem.exists(configPath)) continue
        const text = await Filesystem.readText(configPath)
        const config = JSON.parse(text)
        if (config.mcp?.[args.name]) {
          const edits = modify(text, ["mcp", args.name], undefined, {
            formattingOptions: { tabSize: 2, insertSpaces: true },
          })
          const result = KilocodeMcpConfig.format(configPath, applyEdits(text, edits))
          await Filesystem.write(configPath, result)
          removed = true
          prompts.log.success(`Removed "${args.name}" from ${configPath}`)
          break
        }
      }
      if (!removed) {
        prompts.log.warn(`Server "${args.name}" not found in any config`)
      }
    })
  }),
})

export const McpProxyCommand = cmd({
  command: "_proxy",
  describe: false,
  builder: (yargs) =>
    yargs
      .option("port", { type: "number", demandOption: true })
      .option("command", { type: "string", demandOption: true }),
  handler(args) {
    McpProxy.runForeground({ command: args.command, port: args.port })
  },
})
