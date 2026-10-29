import { describe, expect, test } from "bun:test"
import {
  createDesktopNotifier,
  desktopNotificationArgv,
  desktopNotificationBackendCandidates,
  desktopNotificationEnvironment,
  detectDesktopNotificationBackend,
  isDesktopNotificationsDisabled,
  normalizeNotificationText,
  type DesktopNotificationEnvironment,
  type DesktopNotificationRunner,
} from "@/cli/cmd/tui/desktop-notification"

function environment(input: {
  platform?: NodeJS.Platform
  commands?: string[]
  bus?: boolean
  env?: Record<string, string | undefined>
}): DesktopNotificationEnvironment {
  const commands = new Set(input.commands ?? [])
  return desktopNotificationEnvironment({
    platform: input.platform ?? "linux",
    env: input.env ?? {},
    hasCommand: (name) => commands.has(name),
    hasSessionBus: input.bus ?? true,
  })
}

function runner(calls: string[][], codes: number[] = []): DesktopNotificationRunner {
  return async (argv) => {
    calls.push(argv)
    const index = Math.min(calls.length - 1, codes.length - 1)
    const code = codes.length === 0 ? 0 : codes[index] ?? 0
    return { code, stderr: code === 0 ? "" : `exit ${code}` }
  }
}

describe("desktop notification backends", () => {
  test("prefers notify-send on Linux and falls back to gdbus", () => {
    const env = environment({ commands: ["notify-send", "gdbus"] })
    expect(desktopNotificationBackendCandidates(env)).toEqual(["notify-send", "gdbus"])
    expect(detectDesktopNotificationBackend(env)).toBe("notify-send")
  })

  test("uses gdbus when libnotify is not installed", () => {
    const env = environment({ commands: ["gdbus"] })
    expect(desktopNotificationBackendCandidates(env)).toEqual(["gdbus"])
  })

  test("stays silent without a D-Bus session (ssh, bare TTY)", () => {
    const env = environment({ commands: ["notify-send", "gdbus"], bus: false })
    expect(desktopNotificationBackendCandidates(env)).toEqual([])
    expect(detectDesktopNotificationBackend(env)).toBe("none")
  })

  test("supports macOS through osascript and leaves Windows to the terminal", () => {
    expect(detectDesktopNotificationBackend(environment({ platform: "darwin", commands: ["osascript"] }))).toBe(
      "osascript",
    )
    expect(detectDesktopNotificationBackend(environment({ platform: "darwin", commands: [] }))).toBe("none")
    expect(detectDesktopNotificationBackend(environment({ platform: "win32", commands: ["notify-send"] }))).toBe(
      "none",
    )
  })

  test("NOCOWBOY_DESKTOP_NOTIFICATIONS accepts 0/false/off/no", () => {
    expect(isDesktopNotificationsDisabled(undefined)).toBe(false)
    expect(isDesktopNotificationsDisabled("1")).toBe(false)
    for (const value of ["0", "false", "OFF", " no "]) expect(isDesktopNotificationsDisabled(value)).toBe(true)
  })
})

describe("desktop notification argv", () => {
  test("notify-send receives every field as its own argv item (no shell)", () => {
    expect(
      desktopNotificationArgv("notify-send", {
        title: "Demo",
        message: 'quote " and $HOME `cmd`',
        icon: "dialog-information",
        urgency: "critical",
      }),
    ).toEqual([
      "notify-send",
      "--app-name=NoCowboy",
      "--icon=dialog-information",
      "--urgency=critical",
      "--expire-time=5000",
      "--",
      "Demo",
      'quote " and $HOME `cmd`',
    ])
  })

  test("terminates options so a --help title cannot silence the notification", () => {
    const argv = desktopNotificationArgv("notify-send", { title: "--help", message: "--urgency=critical" })
    expect(argv.slice(-3)).toEqual(["--", "--help", "--urgency=critical"])
  })

  test("strips control characters and caps the message length", () => {
    const message = "\u0007\u001b[31m" + "x".repeat(400)
    const argv = desktopNotificationArgv("notify-send", { title: "t\u0000", message })
    expect(argv.at(-2)).toBe("t")
    expect(argv.at(-1)).toHaveLength(240)
    expect(argv.at(-1)?.startsWith("x")).toBe(true)
  })

  test("gdbus escapes GVariant string literals", () => {
    const argv = desktopNotificationArgv("gdbus", {
      title: 'a "quoted" title',
      message: "line1\nline2\\tail",
      expireMs: 7000,
    })
    expect(argv[0]).toBe("gdbus")
    expect(argv).toContain('"a \\"quoted\\" title"')
    expect(argv).toContain('"line1 line2\\\\tail"')
    expect(argv).toContain("@as []")
    expect(argv).toContain("@a{sv} {'urgency': <byte 1>}")
    expect(argv.at(-1)).toBe("7000")
  })

  test("osascript passes title and message as argv, never interpolated script", () => {
    const argv = desktopNotificationArgv("osascript", { title: 'x" & do shell script "evil', message: "body" })
    expect(argv[0]).toBe("osascript")
    expect(argv[1]).toBe("-e")
    expect(argv[2]).toContain("display notification (item 2 of argv)")
    expect(argv).not.toContain('do shell script "evil"')
    expect(argv.slice(3)).toEqual(['x" & do shell script "evil', "body"])
  })

  test("normalizeNotificationText collapses whitespace", () => {
    expect(normalizeNotificationText("  a \n\t b  ", 10)).toBe("a b")
    expect(normalizeNotificationText("\u0001", 10)).toBe("")
  })
})

describe("createDesktopNotifier", () => {
  test("sends through notify-send when available", async () => {
    const calls: string[][] = []
    const notifier = createDesktopNotifier({
      environment: { platform: "linux", env: {}, hasCommand: (name) => name === "notify-send", hasSessionBus: true },
      runner: runner(calls),
    })

    expect(await notifier.send({ title: "Done", message: "Session done" })).toEqual({
      ok: true,
      backend: "notify-send",
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[0]).toBe("notify-send")
  })

  test("falls back to gdbus when notify-send exits non-zero", async () => {
    const calls: string[][] = []
    const notifier = createDesktopNotifier({
      environment: {
        platform: "linux",
        env: {},
        hasCommand: (name) => name === "notify-send" || name === "gdbus",
        hasSessionBus: true,
      },
      runner: runner(calls, [1, 0]),
    })

    expect(await notifier.send({ title: "Done", message: "Session done" })).toEqual({ ok: true, backend: "gdbus" })
    expect(calls.map((call) => call[0])).toEqual(["notify-send", "gdbus"])
  })

  test("reports failure instead of throwing when every backend fails", async () => {
    const notifier = createDesktopNotifier({
      environment: { platform: "linux", env: {}, hasCommand: (name) => name === "notify-send", hasSessionBus: true },
      runner: async () => {
        throw new Error("spawn failed")
      },
    })

    expect(await notifier.send({ title: "Done", message: "Session done" })).toEqual({
      ok: false,
      backend: "notify-send",
      error: "spawn failed",
    })
  })

  test("disables a backend after three consecutive failures", async () => {
    const calls: string[][] = []
    const notifier = createDesktopNotifier({
      environment: {
        platform: "linux",
        env: {},
        hasCommand: (name) => name === "notify-send" || name === "gdbus",
        hasSessionBus: true,
      },
      runner: runner(calls, [1, 0, 1, 0, 1, 0, 0]),
    })

    for (let index = 0; index < 6; index += 1) {
      // notify-send always fails, gdbus always succeeds
      expect(await notifier.send({ title: "Done", message: "Session done" })).toEqual({
        ok: true,
        backend: "gdbus",
      })
    }
    const notifySendCalls = calls.filter((call) => call[0] === "notify-send")
    expect(notifySendCalls).toHaveLength(3)
    expect(notifier.backend()).toBe("gdbus")
  })

  test("sends nothing when NOCOWBOY_DESKTOP_NOTIFICATIONS=0 or no session bus", async () => {
    const calls: string[][] = []
    const disabled = createDesktopNotifier({
      environment: {
        platform: "linux",
        env: { NOCOWBOY_DESKTOP_NOTIFICATIONS: "0" },
        hasCommand: () => true,
        hasSessionBus: true,
      },
      runner: runner(calls),
    })
    expect(await disabled.send({ title: "Done", message: "done" })).toEqual({ ok: false, backend: "none" })

    const headless = createDesktopNotifier({
      environment: { platform: "linux", env: {}, hasCommand: () => true, hasSessionBus: false },
      runner: runner(calls),
    })
    expect(await headless.send({ title: "Done", message: "done" })).toEqual({ ok: false, backend: "none" })
    expect(calls).toHaveLength(0)
  })

  test("backend() reflects availability", () => {
    const available = createDesktopNotifier({
      environment: { platform: "linux", env: {}, hasCommand: (name) => name === "gdbus", hasSessionBus: true },
      runner: runner([]),
    })
    expect(available.backend()).toBe("gdbus")

    const none = createDesktopNotifier({
      environment: { platform: "linux", env: {}, hasCommand: () => false, hasSessionBus: true },
      runner: runner([]),
    })
    expect(none.backend()).toBe("none")
  })
})
