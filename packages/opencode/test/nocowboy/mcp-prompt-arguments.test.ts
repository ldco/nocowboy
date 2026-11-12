import { describe, expect, test } from "bun:test"
import {
  AUTO_PROJECT_ARGUMENT,
  mcpPromptArguments,
  mcpPromptHints,
} from "../../src/command/mcp-prompt"

describe("mcpPromptArguments — project-scoped MCP prompts", () => {
  test("fills the project argument with the instance project", () => {
    const args = mcpPromptArguments(
      [{ name: "session_summary" }, { name: AUTO_PROJECT_ARGUMENT }],
      "/work/project",
    )
    expect(args).toEqual({ session_summary: "$1", project_dir: "/work/project" })
  })

  test("keeps the project argument out of the user hints and placeholders", () => {
    const declared = [{ name: AUTO_PROJECT_ARGUMENT }, { name: "last" }, { name: "format" }]
    expect(mcpPromptArguments(declared, "/p")).toEqual({ project_dir: "/p", last: "$1", format: "$2" })
    expect(mcpPromptHints(declared)).toEqual(["$1", "$2"])
  })

  test("leaves a prompt that declares no project argument untouched", () => {
    const declared = [{ name: "topic" }]
    expect(mcpPromptArguments(declared, "/p")).toEqual({ topic: "$1" })
    expect(mcpPromptHints(declared)).toEqual(["$1"])
  })

  test("renders a prompt with no arguments as an empty record", () => {
    expect(mcpPromptArguments([], "/p")).toEqual({})
    expect(mcpPromptHints([])).toEqual([])
  })
})
