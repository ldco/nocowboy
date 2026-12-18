import { afterEach, describe, expect, mock, test } from "bun:test"

function args(overrides: Record<string, unknown> = {}) {
  return {
    _: [],
    $0: "kilo",
    message: ["fix", "the", "styles", "in", "src/hero.tsx"],
    command: undefined,
    continue: false,
    session: undefined,
    fork: false,
    "cloud-fork": false,
    cloudFork: false,
    share: false,
    model: undefined,
    agent: undefined,
    format: "default",
    file: undefined,
    title: undefined,
    attach: "http://127.0.0.1:4096",
    password: undefined,
    dir: undefined,
    port: undefined,
    variant: undefined,
    thinking: false,
    auto: false,
    "dangerously-skip-permissions": false,
    dangerouslySkipPermissions: false,
    autopilot: false,
    "max-turns": undefined,
    scope: "default",
    interactive: false,
    demo: false,
    "--": [],
    ...overrides,
  }
}

const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY")

afterEach(() => {
  mock.restore()
  if (tty) {
    Object.defineProperty(process.stdin, "isTTY", tty)
    return
  }
  delete (process.stdin as { isTTY?: boolean }).isTTY
})

async function run(input: Record<string, unknown>, sdk: Record<string, unknown>) {
  mock.module("@nocowboy/sdk/v2", () => ({
    createNocowboyClient: () => sdk,
  }))

  Object.defineProperty(process.stdin, "isTTY", {
    configurable: true,
    value: true,
  })

  const key = JSON.stringify({ time: Date.now(), rand: Math.random() })
  const { RunCommand } = await import(`../../src/cli/cmd/run?${key}`)
  await RunCommand.handler(args(input) as never)
}

function fakeSdk(capture: {
  created: Array<Record<string, unknown>>
  prompted: Array<Record<string, unknown>>
  commanded: Array<Record<string, unknown>>
}) {
  return {
    config: {
      get: async () => ({ data: { share: "manual" } }),
    },
    event: {
      subscribe: async () => ({
        stream: (async function* () {})(),
      }),
    },
    session: {
      create: async (input: Record<string, unknown>) => {
        capture.created.push(input)
        return { data: { id: "ses_min", title: "minimal", directory: "/tmp/project" } }
      },
      prompt: async (input: Record<string, unknown>) => {
        capture.prompted.push(input)
        return { data: undefined }
      },
      command: async (input: Record<string, unknown>) => {
        capture.commanded.push(input)
        return { data: undefined }
      },
    },
  }
}

describe("cli run --scope minimal", () => {
  test("denies repo-scanning tools and injects the minimal instruction into a prompt", async () => {
    const capture = {
      created: [] as Array<Record<string, unknown>>,
      prompted: [] as Array<Record<string, unknown>>,
      commanded: [] as Array<Record<string, unknown>>,
    }
    await run({ scope: "minimal" }, fakeSdk(capture))

    expect(capture.created).toHaveLength(1)
    const permission = capture.created[0]!.permission as Array<Record<string, unknown>>
    expect(permission).toContainEqual({ permission: "glob", action: "deny", pattern: "*" })
    expect(permission).toContainEqual({ permission: "grep", action: "deny", pattern: "*" })
    expect(permission).toContainEqual({ permission: "repo_overview", action: "deny", pattern: "*" })
    expect(permission).toContainEqual({ permission: "task", action: "deny", pattern: "*" })

    expect(capture.prompted).toHaveLength(1)
    expect(capture.prompted[0]!.system).toContain("Minimal context")
    expect(capture.prompted[0]!.system).toContain("ls -R")
    expect(capture.prompted[0]!.parts).toEqual([
      { type: "text", text: "fix the styles in src/hero.tsx" },
    ])
  })

  test("passes --scope minimal to a custom autopilot goal", async () => {
    const capture = {
      created: [] as Array<Record<string, unknown>>,
      prompted: [] as Array<Record<string, unknown>>,
      commanded: [] as Array<Record<string, unknown>>,
    }
    await run({ scope: "minimal", autopilot: true, message: ["fix", "hero", "button"] }, fakeSdk(capture))

    const permission = capture.created[0]!.permission as Array<Record<string, unknown>>
    expect(permission).toContainEqual({ permission: "glob", action: "deny", pattern: "*" })
    expect(capture.commanded).toHaveLength(1)
    expect(capture.commanded[0]!.command).toBe("autopilot")
    expect(capture.commanded[0]!.arguments).toBe("fix hero button --scope minimal")
  })

  test("disables minimal context for the whole roadmap (T2+)", async () => {
    const capture = {
      created: [] as Array<Record<string, unknown>>,
      prompted: [] as Array<Record<string, unknown>>,
      commanded: [] as Array<Record<string, unknown>>,
    }
    await run({ scope: "minimal", autopilot: true, message: [] }, fakeSdk(capture))

    const permission = capture.created[0]!.permission as Array<Record<string, unknown>>
    expect(permission).not.toContainEqual({ permission: "glob", action: "deny", pattern: "*" })
    expect(capture.commanded).toHaveLength(1)
    expect(capture.commanded[0]!.command).toBe("roadmap")
    expect(capture.commanded[0]!.arguments).toBe("")
  })
})
