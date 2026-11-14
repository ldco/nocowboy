// ADR-018 — the trunk metadata contract.
//
// The drift gate is a safety invariant: foreign code must keep blocking a
// merge. These tests pin the NARROWNESS of the admission — harness runtime
// state and project-declared generated docs pass, everything else does not —
// and that the harness never commits its own runtime state as metadata.

import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { Config } from "@/config/config"
import {
  HARNESS_RUNTIME_DIRS,
  isAllowedTrunkPath,
  isCommittableTrunkPath,
  isDeclaredMetadataPath,
  isHarnessStatePath,
  normalizeMetadataPaths,
  roadmapMetadataFromConfig,
  roadmapPipelineFromConfig,
} from "@/nocowboy/roadmap/metadata"

describe("roadmap metadata contract", () => {
  it("normalizes declared paths and refuses escaping ones", () => {
    expect(
      normalizeMetadataPaths([
        "./docs/README.md",
        "public/llms.txt",
        "public/",
        "/etc/passwd",
        "../outside.md",
        "docs/README.md",
        "  docs/README.md  ",
      ]),
    ).toEqual(["docs/README.md", "public/llms.txt", "public"])
  })

  it("reads the roadmap block off a resolved config", () => {
    expect(roadmapMetadataFromConfig(undefined)).toBeUndefined()
    expect(roadmapMetadataFromConfig({})).toBeUndefined()
    expect(roadmapMetadataFromConfig({ roadmap: { metadata_paths: ["/abs"] } })).toBeUndefined()
    expect(roadmapMetadataFromConfig({ roadmap: { metadata_paths: ["public/llms.txt"] } })).toEqual({
      paths: ["public/llms.txt"],
    })
    expect(roadmapMetadataFromConfig({ roadmap: { metadata_generate: " bun run docs:generate " } })).toEqual({
      paths: [],
      generate: "bun run docs:generate",
    })
  })

  it("admits built-in metadata, harness runtime state and declared docs only", () => {
    const contract = { paths: ["docs/README.md", "public"] }
    // Built-in roadmap metadata.
    expect(isAllowedTrunkPath("docs/roadmap.json")).toBe(true)
    expect(isAllowedTrunkPath("docs/features/x.md")).toBe(true)
    // Harness runtime state — the harness writes it during the merge itself.
    expect(isAllowedTrunkPath(".nocowboy/audit/batch-review.json")).toBe(true)
    expect(isAllowedTrunkPath(".nocowboy/worktrees/item/file")).toBe(true)
    // Project-declared generated docs.
    expect(isAllowedTrunkPath("docs/README.md", contract)).toBe(true)
    expect(isAllowedTrunkPath("public/llms.txt", contract)).toBe(true)
    // Foreign code is drift with and without the contract.
    expect(isAllowedTrunkPath("src/a.ts", contract)).toBe(false)
    expect(isAllowedTrunkPath(".gitignore", contract)).toBe(false)
    expect(isDeclaredMetadataPath("publications/x.md", contract)).toBe(false)
  })

  it("never commits harness runtime state as stage metadata", () => {
    const contract = { paths: ["public"] }
    expect(isCommittableTrunkPath("docs/roadmap.json", contract)).toBe(true)
    expect(isCommittableTrunkPath("public/llms.txt", contract)).toBe(true)
    expect(isCommittableTrunkPath(".nocowboy/audit/batch-review.json", contract)).toBe(false)
    expect(isCommittableTrunkPath(".nocowboy/worktrees/a/b", contract)).toBe(false)
    expect(isCommittableTrunkPath("src/a.ts", contract)).toBe(false)
  })

  it("accepts the roadmap block in the config schema", () => {
    const decoded = Schema.decodeUnknownSync(Config.Info)({
      roadmap: { metadata_paths: ["docs/README.md", "public/llms.txt"], metadata_generate: "bun run docs:generate" },
    })
    expect(decoded.roadmap?.metadata_paths).toEqual(["docs/README.md", "public/llms.txt"])
    expect(decoded.roadmap?.metadata_generate).toBe("bun run docs:generate")
    expect(roadmapMetadataFromConfig(decoded)).toEqual({
      paths: ["docs/README.md", "public/llms.txt"],
      generate: "bun run docs:generate",
    })
  })

  it("covers every harness runtime directory, not only the audit ledger", () => {
    expect(isHarnessStatePath(".nocowboy/audit")).toBe(true)
    expect(isHarnessStatePath(".nocowboy/audit/")).toBe(true)
    expect(isHarnessStatePath(".nocowboy/worktrees/item")).toBe(true)
    expect(isHarnessStatePath(".nocowboy/rules/rule.md")).toBe(false)
    expect(HARNESS_RUNTIME_DIRS).toContain(".nocowboy/audit")
    expect(HARNESS_RUNTIME_DIRS).toContain(".nocowboy/worktrees")
  })
})

// ADR-026 — the per-item pipeline is activated by explicit project config, never
// by the contents of docs/roadmap.json.
describe("roadmapPipelineFromConfig", () => {
  it("defaults to enabled when the project says nothing", () => {
    expect(roadmapPipelineFromConfig(undefined)).toBe(true)
    expect(roadmapPipelineFromConfig({})).toBe(true)
    expect(roadmapPipelineFromConfig({ roadmap: {} })).toBe(true)
    expect(roadmapPipelineFromConfig({ roadmap: { pipeline: null } })).toBe(true)
  })

  it("honours an explicit flag", () => {
    expect(roadmapPipelineFromConfig({ roadmap: { pipeline: true } })).toBe(true)
    expect(roadmapPipelineFromConfig({ roadmap: { pipeline: false } })).toBe(false)
  })

  it("is independent of metadata_paths / metadata_generate", () => {
    // A project with no metadata contract still gets the pipeline by default…
    expect(roadmapPipelineFromConfig({ roadmap: { metadata_paths: [] } })).toBe(true)
    // …and an explicit opt-out wins even with a full metadata contract.
    expect(roadmapPipelineFromConfig({ roadmap: { pipeline: false, metadata_paths: ["docs/README.md"] } })).toBe(false)
  })
})
