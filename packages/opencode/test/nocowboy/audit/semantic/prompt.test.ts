import { describe, expect, test } from "bun:test"
import type { GraphSnapshot } from "../../../../src/nocowboy/knowledge-graph/provider"
import {
  SEMANTIC_DEFECT_CLASSES,
  SEMANTIC_PROMPT_SECTIONS,
  renderSemanticPrompt,
  type SemanticPromptPack,
} from "../../../../src/nocowboy/audit/semantic/prompt"
import { buildSemanticSlice } from "../../../../src/nocowboy/audit/semantic/slice"

const pack: SemanticPromptPack = {
  language: "python",
  title: "Python",
  idioms: ["mutable default arguments", "bare except that hides the failure"],
}

const EMPTY_GRAPH: GraphSnapshot = { nodes: [], edges: [], source: "memory", generatedAt: 0 }

function prompt(graph: GraphSnapshot = EMPTY_GRAPH): string {
  const slice = buildSemanticSlice({ subsystem: "workers", language: "python", files: ["workers/job.py"], graph })
  return renderSemanticPrompt({ language: "python", pack, slice })
}

describe("semantic prompt", () => {
  test("pins every key section", () => {
    const text = prompt()
    for (const section of Object.values(SEMANTIC_PROMPT_SECTIONS)) expect(text).toContain(section)
    for (const defect of SEMANTIC_DEFECT_CLASSES) expect(text).toContain(`\`${defect.id}\``)
  })

  test("is language-aware and lists the pack idioms", () => {
    const text = prompt()
    expect(text).toContain("language: `python` (Python)")
    expect(text).toContain("- mutable default arguments")
    expect(text).toContain("- bare except that hides the failure")
  })

  test("ends with the exact output fields and the discard rule", () => {
    const text = prompt()
    for (const field of ["`claim`", "`file`", "`line`", "`evidence`", "`repro`", "`confidence`"]) {
      expect(text).toContain(field)
    }
    expect(text).toContain('must be `"hypothesis"`')
    expect(text).toContain("discarded by the validator")
  })

  test("renders empty slice sections as none instead of omitting them", () => {
    const text = prompt()
    expect(text).toContain("### Symbols (0)")
    expect(text).toContain("### Calls (0)")
    expect(text).toContain("### Imports (0)")
    expect(text).toContain("- none")
  })
})
