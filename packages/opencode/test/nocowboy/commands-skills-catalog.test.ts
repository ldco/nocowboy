import { afterAll, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { ConfigCommand } from "../../src/config/command"
import { Skill } from "../../src/skill"
import { Frontmatter } from "../../src/util/frontmatter"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// The catalog spans project commands, shipped commands, and both skill scopes.
// These tests keep it honest: every entry explains what it does and when to use
// it, and the consolidated entries are the only ones left.
const root = path.resolve(import.meta.dir, "../../../..")

const directories = {
  projectCommands: path.join(root, ".nocowboy", "command"),
  shippedCommands: path.join(root, "packaging", "config", "command"),
  projectSkills: path.join(root, ".nocowboy", "skills"),
  shippedSkills: path.join(root, "packaging", "config", "skills"),
}

async function commandFiles(dir: string) {
  const names = await fs.readdir(dir)
  return names.filter((name) => name.endsWith(".md")).map((name) => path.join(dir, name))
}

async function skillFiles(dir: string) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dir, entry.name, "SKILL.md"))
}

async function catalogFiles() {
  const files = await Promise.all([
    commandFiles(directories.projectCommands),
    commandFiles(directories.shippedCommands),
    skillFiles(directories.projectSkills),
    skillFiles(directories.shippedSkills),
  ])
  return files.flat().sort()
}

describe("command/skill catalog frontmatter", () => {
  test("every command and skill has a non-empty description and when", async () => {
    const files = await catalogFiles()
    expect(files.length).toBeGreaterThan(0)

    const problems: string[] = []
    for (const file of files) {
      const text = await fs.readFile(file, "utf8")
      let data: Record<string, unknown>
      try {
        data = Frontmatter.parse(text).data
      } catch (error) {
        problems.push(`${path.relative(root, file)}: unparseable frontmatter (${String(error)})`)
        continue
      }
      for (const field of ["description", "when"] as const) {
        const value = data[field]
        if (typeof value !== "string" || value.trim() === "") {
          problems.push(`${path.relative(root, file)}: missing or empty "${field}"`)
        }
      }
    }

    expect(problems).toEqual([])
  })

  test("consolidated entries replaced the duplicates", async () => {
    const commandNames = [
      ...(await commandFiles(directories.projectCommands)),
      ...(await commandFiles(directories.shippedCommands)),
    ].map((file) => path.basename(file, ".md"))
    const skillNames = [
      ...(await skillFiles(directories.projectSkills)),
      ...(await skillFiles(directories.shippedSkills)),
    ].map((file) => path.basename(path.dirname(file)))

    // One sandbox entry per command scope, with modes inside it.
    for (const dir of [directories.projectCommands, directories.shippedCommands]) {
      const sandbox = (await commandFiles(dir)).map((file) => path.basename(file)).filter((name) => name.startsWith("sandbox"))
      expect(sandbox, `${dir} should hold exactly one sandbox command`).toEqual(["sandbox.md"])
    }

    for (const legacy of [
      "sandbox-start",
      "sandbox-apply",
      "sandbox-diff",
      "sandbox-abort",
      "sandbox-docker",
      "ponytail-audit",
      "ponytail-debt",
    ]) {
      expect(commandNames, `legacy command ${legacy} still ships`).not.toContain(legacy)
    }

    for (const feature of ["sandbox", "ponytail-review"]) {
      expect(commandNames, `missing consolidated command ${feature}`).toContain(feature)
    }

    // Ralph's four tracker skills are gone; the two overlapping design skills
    // collapsed into frontend-design.
    expect(skillNames.filter((name) => name.startsWith("ralph-tui-"))).toEqual([])
    expect(skillNames).toContain("frontend-design")
    expect(skillNames).not.toContain("web-design-guidelines")
  })
})

describe("when field parsing", () => {
  const dirs: string[] = []
  afterAll(async () => {
    await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true })))
  })

  async function tmpdir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nocowboy-catalog-"))
    dirs.push(dir)
    return dir
  }

  test("command frontmatter carries when into ConfigCommand.Info", async () => {
    const dir = await tmpdir()
    await fs.mkdir(path.join(dir, "command"), { recursive: true })
    await Bun.write(
      path.join(dir, "command", "probe.md"),
      `---
description: Probe command
when: Use this when probing the loader
---

Probe body.
`,
    )

    const loaded = await ConfigCommand.load(dir, undefined, true)
    expect(loaded.probe?.description).toBe("Probe command")
    expect(loaded.probe?.when).toBe("Use this when probing the loader")
  })

  const it = testEffect(Layer.mergeAll(Skill.defaultLayer, CrossSpawnSpawner.defaultLayer))

  it.live("skill frontmatter carries when into Skill.Info", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".nocowboy", "skill", "probe", "SKILL.md"),
              `---
name: probe
description: Probe skill
when: Use this when probing skills
---

Probe skill body.
`,
            ),
          )

          const skill = yield* Skill.Service
          const item = yield* skill.get("probe")
          expect(item?.description).toBe("Probe skill")
          expect(item?.when).toBe("Use this when probing skills")
        }),
      { git: true },
    ),
  )
})
