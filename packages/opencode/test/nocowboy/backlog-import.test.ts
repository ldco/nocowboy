import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  formatImportResult,
  importBacklog,
  mergeBacklogEntries,
  parseBacklogMarkdown,
  parseHumanBacklogFile,
  regenerateRoadmapDocs,
  slugifyTitle,
} from "@/nocowboy/roadmap/backlog-import"

const roots: string[] = []

function tmpProject(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backlog-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({
      versions: [
        { tag: "v1.0.0", description: "one" },
        { tag: "v1.10.0", description: "ten" },
      ],
      features: [{ id: "existing-idea", title: "Existing idea", status: "in_progress", version: "v1.0.0" }],
    }, null, 2) + "\n",
  )
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("slugifyTitle", () => {
  it("keeps unicode letters so Russian backlog titles get stable ids", () => {
    expect(slugifyTitle("YandexGPT / GigaChat провайдеры")).toBe("yandexgpt-gigachat-провайдеры")
    expect(slugifyTitle("  ")).toBe("")
  })
})

describe("parseBacklogMarkdown", () => {
  it("turns every h2 section into an entry with its prose as notes", () => {
    const entries = parseBacklogMarkdown([
      "# Backlog",
      "## Rate limiting",
      "Add a token bucket.",
      "",
      "## Offline mode",
      "Queue turns while offline.",
    ].join("\n"))
    expect(entries.map((entry) => entry.title)).toEqual(["Rate limiting", "Offline mode"])
    expect(entries[0].notes).toContain("token bucket")
    expect(entries[0].source).toBe("docs/BACKLOG.md")
  })

  it("reads a generic container as bullets, checkboxes and h3 subheads", () => {
    const entries = parseBacklogMarkdown([
      "## Идеи",
      "- Провайдеры Yandex",
      "- [ ] Кэш эмбеддингов",
      "- [x] Уже сделано",
      "### Мобильный клиент",
      "PWA и push.",
      "_Пока пусто._",
    ].join("\n"))
    expect(entries.map((entry) => entry.title)).toEqual(["Провайдеры Yandex", "Кэш эмбеддингов", "Мобильный клиент"])
    expect(entries[2].notes).toContain("PWA")
  })

  it("ignores a placeholder-only backlog", () => {
    expect(parseBacklogMarkdown("## Идеи\n\n_Пока пусто._\n")).toEqual([])
  })
})

describe("parseHumanBacklogFile", () => {
  it("uses the filename as the id and the first h1 as the title", () => {
    const entry = parseHumanBacklogFile({
      name: "CM-00-EPIC-commerce.md",
      text: "# CM-00 — Commerce on the new system\n\nLong research notes.\n",
      source: "docs/human_backlog/CM-00-EPIC-commerce.md",
    })
    expect(entry?.id).toBe("cm-00-epic-commerce")
    expect(entry?.title).toBe("CM-00 — Commerce on the new system")
    expect(entry?.notes).toContain("Long research notes")
  })

  it("skips the folder README and falls back to the filename", () => {
    expect(parseHumanBacklogFile({ name: "README.md", text: "# index\n", source: "docs/human_backlog/README.md" })).toBeUndefined()
    const entry = parseHumanBacklogFile({ name: "offline_mode.md", text: "no heading\n", source: "docs/human_backlog/offline_mode.md" })
    expect(entry?.title).toBe("offline mode")
  })
})

describe("mergeBacklogEntries", () => {
  it("dedupes by title and never invents a version", () => {
    const data = {
      versions: [{ tag: "v0.9.0", description: "old" }, { tag: "v0.10.0", description: "new" }],
      features: [{ id: "existing", title: "Existing  idea!", status: "planned" }],
    }
    const merged = mergeBacklogEntries(data, [
      { id: "existing", title: "Existing idea", source: "docs/BACKLOG.md" },
      { id: "new-one", title: "New one", source: "docs/BACKLOG.md" },
    ])
    expect(merged.added.map((feature) => feature.id)).toEqual(["new-one"])
    expect(merged.skipped).toBe(1)
    expect(merged.added[0]).toMatchObject({ status: "planned" })
    expect(merged.added[0].version).toBeUndefined()
  })

  it("namespaces colliding ids instead of overwriting", () => {
    const merged = mergeBacklogEntries(
      { versions: [], features: [{ id: "same", title: "Other", status: "planned" }] },
      [{ id: "same", title: "Different", source: "docs/human_backlog/same.md" }],
    )
    expect(merged.added[0].id).toBe("same-2")
  })
})

describe("importBacklog", () => {
  it("adds both sources, leaves them untouched, and is idempotent", () => {
    const root = tmpProject()
    writeFileSync(path.join(root, "docs", "BACKLOG.md"), "## New feature\nDo the thing.\n")
    mkdirSync(path.join(root, "docs", "human_backlog"), { recursive: true })
    const humanFile = path.join(root, "docs", "human_backlog", "CM-01-ui.md")
    writeFileSync(humanFile, "# CM-01 — UI conformance\n\nNotes here.\n")

    const first = importBacklog(root)
    expect(first.ok).toBe(true)
    expect(first.added).toBe(2)
    expect(first.sources).toEqual(["docs/BACKLOG.md", "docs/human_backlog/"])

    const roadmap = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
    expect(roadmap.features.map((f: any) => [f.id, f.status, f.version])).toEqual([
      ["existing-idea", "in_progress", "v1.0.0"],
      ["new-feature", "planned", undefined],
      ["cm-01-ui", "planned", undefined],
    ])
    expect(readFileSync(humanFile, "utf-8")).toContain("Notes here")
    expect(readFileSync(path.join(root, "docs", "BACKLOG.md"), "utf-8")).toBe("## New feature\nDo the thing.\n")

    const second = importBacklog(root)
    expect(second.ok).toBe(true)
    expect(second.added).toBe(0)
    expect(second.skipped).toBe(2)
  })

  it("reads docs/human-backlog (hyphen) too and reports the actual sources", () => {
    const root = tmpProject()
    mkdirSync(path.join(root, "docs", "human-backlog"), { recursive: true })
    writeFileSync(path.join(root, "docs", "human-backlog", "idea.md"), "# Idea\n")
    const result = importBacklog(root)
    expect(result.added).toBe(1)
    expect(result.sources).toEqual(["docs/human-backlog/"])
    expect(formatImportResult(result)).toContain("added 1 feature")
  })

  it("says there is nothing to import for a placeholder-only backlog", () => {
    const root = tmpProject()
    writeFileSync(path.join(root, "docs", "BACKLOG.md"), "## Идеи\n\n_Пока пусто._\n")
    const result = importBacklog(root)
    expect(result.ok).toBe(true)
    expect(result.added).toBe(0)
    expect(result.skipped).toBe(0)
    expect(formatImportResult(result)).toContain("nothing to import")
  })

  it("regenerates docs only when the project ships a generator", () => {
    const root = tmpProject()
    expect(regenerateRoadmapDocs(root)).toEqual({ ok: true, skipped: true })

    mkdirSync(path.join(root, "scripts"), { recursive: true })
    writeFileSync(path.join(root, "scripts", "generate-docs.ts"), 'await Bun.write("generated.txt", "yes")\n')
    const result = regenerateRoadmapDocs(root)
    expect(result).toEqual({ ok: true, skipped: false })
    expect(readFileSync(path.join(root, "generated.txt"), "utf-8")).toBe("yes")
  })

  it("fails with a readable message when there is no roadmap", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backlog-empty-"))
    roots.push(root)
    const result = importBacklog(root)
    expect(result.ok).toBe(false)
    expect(formatImportResult(result)).toContain("docs/roadmap.json not found")
  })
})
