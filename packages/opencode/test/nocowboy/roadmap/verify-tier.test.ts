// ADR-031 D1: a verify list carries two different proofs, and the tier says which
// one a directive is. An unmarked directive is a stage proof, so an existing
// roadmap behaves exactly as before.

import { describe, expect, it } from "bun:test"
import {
  compileVerifyTier,
  directivesOf,
  filterTier,
  hasTierVerify,
  releaseProofs,
  tierOf,
} from "../../../src/nocowboy/roadmap/verify-tier"

describe("tierOf", () => {
  it("treats an unmarked directive as a stage proof", () => {
    expect(tierOf({ type: "file", path: "docs/features/x.md" })).toBe("stage")
    expect(tierOf("bun run test")).toBe("stage")
    expect(tierOf(undefined)).toBe("stage")
  })

  it("reads the release tier off the directive", () => {
    expect(tierOf({ type: "cmd", command: "bun run test", tier: "release" })).toBe("release")
  })

  it("ignores an unknown tier value rather than trusting it", () => {
    expect(tierOf({ type: "cmd", command: "x", tier: "everything" })).toBe("stage")
  })
})

describe("filterTier", () => {
  const feature = {
    id: "ds-20",
    verify: [{ type: "file", path: "a.md" }, { type: "cmd", command: "bun run test", tier: "release" }],
  }

  it("keeps only the requested tier and leaves the source intact", () => {
    expect((filterTier(feature, "release") as { verify: unknown[] }).verify).toEqual([
      { type: "cmd", command: "bun run test", tier: "release" },
    ])
    expect(directivesOf(feature)).toHaveLength(2)
  })

  it("reports whether a tier has any directive at all", () => {
    expect(hasTierVerify(feature, "stage")).toBe(true)
    expect(hasTierVerify(feature, "release")).toBe(true)
    expect(hasTierVerify({ id: "x" }, "release")).toBe(false)
  })
})

describe("compileVerifyTier", () => {
  it("compiles the stage directives only, so a merge runs targeted proof", () => {
    const result = compileVerifyTier(
      {
        id: "ds-20",
        verify: [
          { type: "grep", path: "src/app.css", pattern: "--color-bg" },
          { type: "cmd", command: "pnpm run check:all", tier: "release" },
        ],
      },
      "stage",
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.commands.map((command) => command.cmd)).toEqual([
      "grep -q -e '--color-bg' 'src/app.css'",
    ])
  })

  it("refuses a merge gate that only declares release proofs, and says how to fix it", () => {
    const result = compileVerifyTier(
      { id: "ds-24", verify: [{ type: "cmd", command: "pnpm run check:all", tier: "release" }] },
      "stage",
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('"ds-24" has no stage verify directive')
    expect(result.error).toContain('tier: "release"')
  })

  it("refuses a release gate when nothing is marked for it", () => {
    const result = compileVerifyTier({ id: "ds-20", verify: ["bun test test/a.test.ts"] }, "release")

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("no command is marked")
  })
})

describe("releaseProofs", () => {
  it("runs a shared project gate once, naming every feature that declared it", () => {
    const shared = { type: "cmd", command: "pnpm run check:all", tier: "release" }
    const proofs = releaseProofs([
      { id: "ds-20", verify: [shared] },
      { id: "ds-24", verify: [shared] },
      { id: "ds-25", verify: ["bun test test/a.test.ts"] },
    ])

    expect(proofs).toHaveLength(1)
    expect(proofs[0]?.cmd).toBe("pnpm run check:all")
    expect(proofs[0]?.declaredBy).toEqual(['"ds-20"', '"ds-24"'])
  })

  it("has nothing to run when the plan declares no release proof", () => {
    expect(releaseProofs([{ id: "a", verify: ["bun test test/a.test.ts"] }])).toEqual([])
  })
})
