/**
 * Desktop (system) notifications for the TUI.
 *
 * Linux desktops all speak the same D-Bus service (`org.freedesktop.Notifications`):
 * KDE Plasma, GNOME, XFCE, Cinnamon, MATE, Deepin, Sway/wlroots users with a
 * notification daemon installed. We reach it through `notify-send`, the reference
 * client shipped by libnotify, and fall back to `gdbus call` when libnotify is not
 * installed but GLib is. No D-Bus session means no desktop notifications — the TUI
 * then keeps its terminal (OSC) notifications, so SSH sessions stay quiet.
 *
 * Nothing here may block or crash the TUI: every call is bounded by a timeout and
 * every failure is reported as data, never thrown.
 */
import { existsSync } from "node:fs"
import * as path from "node:path"
import stripAnsi from "strip-ansi"

export type DesktopNotificationBackend = "notify-send" | "gdbus" | "osascript"

export type DesktopNotificationUrgency = "low" | "normal" | "critical"

export type DesktopNotificationInput = {
  title: string
  message: string
  urgency?: DesktopNotificationUrgency
  /** Freedesktop icon name, e.g. "dialog-information" or an absolute path. */
  icon?: string
  /** How long the daemon keeps the notification on screen (milliseconds). */
  expireMs?: number
}

export type DesktopNotificationResult = {
  ok: boolean
  backend: DesktopNotificationBackend | "none"
  error?: string
}

export type DesktopNotificationHost = {
  send(input: DesktopNotificationInput): Promise<DesktopNotificationResult>
  backend(): DesktopNotificationBackend | "none"
  dispose(): void
}

export type DesktopNotificationEnvironment = {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  hasCommand(name: string): boolean
  hasSessionBus: boolean
}

export type DesktopNotificationRunner = (
  argv: string[],
  timeoutMs: number,
) => Promise<{ code: number; stderr: string }>

const APP_NAME = "NoCowboy"
const TITLE_LIMIT = 120
const MESSAGE_LIMIT = 240
const DEFAULT_EXPIRE_MS = 5000
const DEFAULT_TIMEOUT_MS = 2000
/** After this many consecutive failures a backend is skipped for the process lifetime. */
const FAILURE_LIMIT = 3

export function isDesktopNotificationsDisabled(value: string | undefined) {
  if (value === undefined) return false
  const normalized = value.trim().toLowerCase()
  return normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no"
}

function sessionBusPresent(env: Record<string, string | undefined>, exists = existsSync) {
  if (env.DBUS_SESSION_BUS_ADDRESS?.trim()) return true
  const runtime = env.XDG_RUNTIME_DIR?.trim()
  if (!runtime) return false
  try {
    return exists(path.join(runtime, "bus"))
  } catch {
    return false
  }
}

export function desktopNotificationEnvironment(
  overrides: Partial<DesktopNotificationEnvironment> = {},
): DesktopNotificationEnvironment {
  const env = overrides.env ?? (process.env as Record<string, string | undefined>)
  return {
    platform: overrides.platform ?? process.platform,
    env,
    hasCommand: overrides.hasCommand ?? ((name: string) => Bun.which(name) !== null),
    hasSessionBus: overrides.hasSessionBus ?? sessionBusPresent(env),
  }
}

export function desktopNotificationBackendCandidates(
  environment: DesktopNotificationEnvironment,
): DesktopNotificationBackend[] {
  if (environment.platform === "darwin") {
    return environment.hasCommand("osascript") ? ["osascript"] : []
  }
  if (environment.platform !== "linux") return []
  if (!environment.hasSessionBus) return []
  const candidates: DesktopNotificationBackend[] = []
  if (environment.hasCommand("notify-send")) candidates.push("notify-send")
  if (environment.hasCommand("gdbus")) candidates.push("gdbus")
  return candidates
}

export function detectDesktopNotificationBackend(
  environment: DesktopNotificationEnvironment,
): DesktopNotificationBackend | "none" {
  return desktopNotificationBackendCandidates(environment)[0] ?? "none"
}

export function normalizeNotificationText(value: string | undefined, limit: number) {
  const text = stripAnsi(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return Array.from(text).slice(0, limit).join("")
}

const URGENCY_HINT: Record<DesktopNotificationUrgency, number> = {
  low: 0,
  normal: 1,
  critical: 2,
}

/** GVariant string literal, used by `gdbus call` (it parses each argv item as GVariant). */
function gvariantString(value: string) {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
  return `"${escaped}"`
}

const OSASCRIPT_NOTIFY = [
  "on run argv",
  "display notification (item 2 of argv) with title (item 1 of argv)",
  "end run",
].join("\n")

export function desktopNotificationArgv(
  backend: DesktopNotificationBackend,
  input: DesktopNotificationInput,
): string[] {
  const title = normalizeNotificationText(input.title, TITLE_LIMIT) || APP_NAME
  const message = normalizeNotificationText(input.message, MESSAGE_LIMIT) || " "
  const icon = normalizeNotificationText(input.icon, 200) || "dialog-information"
  const urgency = input.urgency ?? "normal"
  const expireMs = Math.max(0, Math.trunc(input.expireMs ?? DEFAULT_EXPIRE_MS))

  if (backend === "notify-send") {
    return [
      "notify-send",
      `--app-name=${APP_NAME}`,
      `--icon=${icon}`,
      `--urgency=${urgency}`,
      `--expire-time=${expireMs}`,
      // Terminate option parsing: a session title like "--help" must stay data.
      "--",
      title,
      message,
    ]
  }

  if (backend === "gdbus") {
    return [
      "gdbus",
      "call",
      "--session",
      "--dest",
      "org.freedesktop.Notifications",
      "--object-path",
      "/org/freedesktop/Notifications",
      "--method",
      "org.freedesktop.Notifications.Notify",
      gvariantString(APP_NAME),
      "0",
      gvariantString(icon),
      gvariantString(title),
      gvariantString(message),
      "@as []",
      `@a{sv} {'urgency': <byte ${URGENCY_HINT[urgency]}>}`,
      String(expireMs),
    ]
  }

  return ["osascript", "-e", OSASCRIPT_NOTIFY, title, message]
}

const defaultRunner: DesktopNotificationRunner = async (argv, timeoutMs) => {
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "pipe" })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<{ code: number; stderr: string }>((resolve) => {
    timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {
        // already exited
      }
      resolve({ code: 124, stderr: "desktop notification timed out" })
    }, timeoutMs)
  })
  const exited = (async () => {
    const stderr = await new Response(proc.stderr).text()
    const code = await proc.exited
    return { code, stderr }
  })()
  try {
    return await Promise.race([exited, timedOut])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function createDesktopNotifier(
  options: {
    environment?: Partial<DesktopNotificationEnvironment>
    runner?: DesktopNotificationRunner
    timeoutMs?: number
  } = {},
): DesktopNotificationHost {
  const environment = desktopNotificationEnvironment(options.environment)
  const runner = options.runner ?? defaultRunner
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const disabled = isDesktopNotificationsDisabled(environment.env.NOCOWBOY_DESKTOP_NOTIFICATIONS)
  const candidates = disabled ? [] : desktopNotificationBackendCandidates(environment)
  const failures = new Map<DesktopNotificationBackend, number>()

  return {
    backend() {
      return candidates.find((candidate) => (failures.get(candidate) ?? 0) < FAILURE_LIMIT) ?? "none"
    },
    async send(input) {
      let last: DesktopNotificationResult = { ok: false, backend: "none" }
      for (const backend of candidates) {
        if ((failures.get(backend) ?? 0) >= FAILURE_LIMIT) continue
        try {
          const result = await runner(desktopNotificationArgv(backend, input), timeoutMs)
          if (result.code === 0) {
            failures.delete(backend)
            return { ok: true, backend }
          }
          failures.set(backend, (failures.get(backend) ?? 0) + 1)
          last = { ok: false, backend, error: result.stderr.trim() || `exit code ${result.code}` }
        } catch (error) {
          failures.set(backend, (failures.get(backend) ?? 0) + 1)
          last = { ok: false, backend, error: error instanceof Error ? error.message : String(error) }
        }
      }
      return last
    },
    dispose() {
      failures.clear()
    },
  }
}
