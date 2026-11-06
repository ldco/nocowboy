import { describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseRenameMap, rewriteRoadmapVerify, rewriteVerifyPath } from "@/nocowboy/roadmap/verify-drift"

function fixture(roadmap: unknown): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-verify-drift-"))
  fs.mkdirSync(path.join(root, "docs"), { recursive: true })
  fs.writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify(roadmap, null, 2) + "\n", "utf8")
  return root
}

const renames = parseRenameMap(
  [
    "R100\tsrc/lib/components/atoms/PageHeader.svelte\tsrc/lib/components/ui/PageHeader.svelte",
    "R087\tsrc/lib/components/complex/TheHeader.svelte\tsrc/lib/components/layout/TheHeader.svelte",
    "M\tsrc/lib/components/ui/Button.svelte\tsrc/lib/components/ui/Button.svelte",
  ].join("\n"),
)

describe("verify-path drift", () => {
  it("parses only rename entries and ignores modifications", () => {
    expect([...renames]).toEqual([
      ["src/lib/components/atoms/PageHeader.svelte", "src/lib/components/ui/PageHeader.svelte"],
      ["src/lib/components/complex/TheHeader.svelte", "src/lib/components/layout/TheHeader.svelte"],
    ])
  })

  it("keeps the ./ spelling of a moved verify path", () => {
    expect(rewriteVerifyPath("./src/lib/components/atoms/PageHeader.svelte", renames)).toBe(
      "./src/lib/components/ui/PageHeader.svelte",
    )
    expect(rewriteVerifyPath("src/lib/components/complex/TheHeader.svelte", renames)).toBe(
      "src/lib/components/layout/TheHeader.svelte",
    )
    expect(rewriteVerifyPath("src/lib/components/ui/Button.svelte", renames)).toBeUndefined()
  })

  it("rewrites file and grep paths and cmd strings, and nothing else", () => {
    const root = fixture({
      features: [
        {
          id: "old-shell",
          status: "done",
          verify: [
            { type: "file", path: "./src/lib/components/atoms/PageHeader.svelte" },
            { type: "grep", path: "./src/lib/components/complex/TheHeader.svelte", pattern: "variant" },
            { type: "cmd", command: "npx vitest run src/lib/components/complex/TheHeader.svelte" },
            { type: "file", path: "./src/lib/components/ui/Button.svelte" },
          ],
        },
        { id: "unrelated", status: "done", verify: [{ type: "file", path: "./src/routes/+page.svelte" }] },
      ],
    })

    const result = rewriteRoadmapVerify(root, renames)
    expect(result.ok).toBe(true)
    expect(result.updated).toBe(3)
    expect(result.changed).toEqual(["old-shell"])

    const written = JSON.parse(fs.readFileSync(path.join(root, "docs", "roadmap.json"), "utf8"))
    expect(written.features[0].verify[0].path).toBe("./src/lib/components/ui/PageHeader.svelte")
    expect(written.features[0].verify[1].path).toBe("./src/lib/components/layout/TheHeader.svelte")
    expect(written.features[0].verify[2].command).toBe("npx vitest run src/lib/components/layout/TheHeader.svelte")
    expect(written.features[0].verify[3].path).toBe("./src/lib/components/ui/Button.svelte")
    expect(written.features[1].verify[0].path).toBe("./src/routes/+page.svelte")

    // Idempotent: the old path is gone, so a second pass is a no-op.
    expect(rewriteRoadmapVerify(root, renames)).toMatchObject({ ok: true, updated: 0, changed: [] })
  })

  it("rewrites the finished archive as well as the active plan", () => {
    const root = fixture({ features: [] })
    fs.writeFileSync(
      path.join(root, "docs", "roadmap-finished.json"),
      JSON.stringify(
        { features: [{ id: "archived", verify: [{ type: "file", path: "./src/lib/components/atoms/PageHeader.svelte" }] }] },
        null,
        2,
      ) + "\n",
      "utf8",
    )
    const result = rewriteRoadmapVerify(root, renames)
    expect(result.ok).toBe(true)
    expect(result.updated).toBe(1)
    expect(result.changed).toEqual(["archived"])
    const written = JSON.parse(fs.readFileSync(path.join(root, "docs", "roadmap-finished.json"), "utf8"))
    expect(written.features[0].verify[0].path).toBe("./src/lib/components/ui/PageHeader.svelte")
  })

  it("is a no-op without renames and reports an unreadable roadmap", () => {
    expect(rewriteRoadmapVerify(os.tmpdir(), new Map())).toMatchObject({ ok: true, updated: 0 })
    const missing = fs.mkdtempSync(path.join(os.tmpdir(), "nc-verify-drift-missing-"))
    expect(rewriteRoadmapVerify(missing, renames).ok).toBe(false)
  })
})
