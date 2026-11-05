import { describe, expect, test } from "bun:test"
import {
  PRESETS,
  SCREEN_TOOLS,
  envOverride,
  installCommands,
  platformOf,
  resolvePreset,
  resolveScreen,
  type ToolContext,
} from "@/nocowboy/external-tools/presets"

const ctx: ToolContext = { root: "/repo" }

function lookup(...available: string[]) {
  return (bin: string) => (available.includes(bin) ? `/usr/bin/${bin}` : undefined)
}

describe("presets", () => {
  test("every screen has at least one permissive candidate", () => {
    for (const screen of SCREEN_TOOLS) {
      const preset = PRESETS[screen]
      expect(preset.candidates.length).toBeGreaterThan(0)
      for (const tool of preset.candidates) {
        expect(["MIT", "Apache-2.0", "BSD-3-Clause"]).toContain(tool.license)
        expect(tool.url.startsWith("https://")).toBe(true)
        for (const platform of ["linux", "macos", "windows"] as const) {
          expect(tool.install[platform].length).toBeGreaterThan(0)
        }
      }
    }
  })

  test("candidate ids are unique inside a screen", () => {
    for (const screen of SCREEN_TOOLS) {
      const ids = PRESETS[screen].candidates.map((tool) => tool.id)
      expect(new Set(ids).size).toBe(ids.length)
    }
  })
})

describe("resolvePreset", () => {
  test("picks the first candidate found on PATH", () => {
    const result = resolvePreset(PRESETS.git, ctx, lookup("lazygit", "gitui"))
    expect(result.status).toBe("found")
    if (result.status !== "found") return
    expect(result.tool.id).toBe("lazygit")
    expect(result.bin).toBe("/usr/bin/lazygit")
    expect(result.args).toEqual([])
  })

  test("falls back to the next candidate", () => {
    const result = resolvePreset(PRESETS.git, ctx, lookup("gitui"))
    expect(result.status).toBe("found")
    if (result.status !== "found") return
    expect(result.tool.id).toBe("gitui")
  })

  test("reports missing with install commands when nothing is installed", () => {
    const result = resolvePreset(PRESETS.api, ctx, lookup())
    expect(result.status).toBe("missing")
    if (result.status !== "missing") return
    expect(result.tool.id).toBe("posting")
    expect(result.install.linux).toContain("posting")
    expect(result.install.macos).toContain("posting")
    expect(result.install.windows).toContain("posting")
  })

  test("an override moves the requested tool first", () => {
    const result = resolvePreset(PRESETS.git, ctx, lookup("lazygit", "gitui"), "gitui")
    expect(result.status).toBe("found")
    if (result.status !== "found") return
    expect(result.tool.id).toBe("gitui")
  })

  test("an unknown override keeps the default order", () => {
    const result = resolvePreset(PRESETS.git, ctx, lookup("lazygit"), "nope")
    expect(result.status).toBe("found")
    if (result.status !== "found") return
    expect(result.tool.id).toBe("lazygit")
  })

  test("no override in a bare context selects the first installed", () => {
    const result = resolveScreen("db", ctx, lookup("dblab"))
    expect(result.status).toBe("found")
    if (result.status !== "found") return
    expect(result.tool.id).toBe("dblab")
  })
})

describe("arguments", () => {
  test("db tools take the URL or the sqlite file", () => {
    const db = PRESETS.db.candidates
    const lazysql = db.find((tool) => tool.id === "lazysql")!
    const dblab = db.find((tool) => tool.id === "dblab")!

    expect(lazysql.args({ root: "/repo" })).toEqual([])
    expect(lazysql.args({ root: "/repo", db: { url: "postgres://u:p@h/db" } })).toEqual([
      "postgres://u:p@h/db",
    ])
    expect(lazysql.args({ root: "/repo", db: { file: "/tmp/app.db" } })).toEqual(["/tmp/app.db"])

    expect(dblab.args({ root: "/repo", db: { url: "postgres://u:p@h/db" } })).toEqual([
      "--url",
      "postgres://u:p@h/db",
    ])
    expect(dblab.args({ root: "/repo", db: { file: "/tmp/app.db" } })).toEqual([
      "--url",
      "file:/tmp/app.db",
    ])
  })

  test("api tools take the collection directory", () => {
    const posting = PRESETS.api.candidates.find((tool) => tool.id === "posting")!
    const atac = PRESETS.api.candidates.find((tool) => tool.id === "atac")!
    const api = { collection: "/repo/.posting" }
    expect(posting.args({ root: "/repo", api })).toEqual(["--collection", "/repo/.posting"])
    expect(atac.args({ root: "/repo", api })).toEqual(["--directory", "/repo/.posting"])
    expect(posting.args({ root: "/repo" })).toEqual([])
  })
})

describe("platform helpers", () => {
  test("maps node platforms to UI names", () => {
    expect(platformOf("darwin")).toBe("macos")
    expect(platformOf("win32")).toBe("windows")
    expect(platformOf("linux")).toBe("linux")
    expect(platformOf("freebsd")).toBe("linux")
  })

  test("env override reads the per-screen variable", () => {
    expect(envOverride("git", { NOCOWBOY_GIT_TOOL: "gitui" } as NodeJS.ProcessEnv)).toBe("gitui")
    expect(envOverride("git", {} as NodeJS.ProcessEnv)).toBeUndefined()
  })

  test("installCommands returns all three platforms", () => {
    const commands = installCommands(PRESETS.git.candidates[0]!)
    expect(Object.keys(commands).sort()).toEqual(["linux", "macos", "windows"])
  })
})
