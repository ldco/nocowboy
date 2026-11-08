import { describe, expect, test } from "bun:test"
import { collapseSystemForCaching } from "../../../src/session/system-messages"

describe("collapseSystemForCaching", () => {
  test("leaves a two-part system prompt untouched", () => {
    const system = ["header", "anchors"]
    expect(collapseSystemForCaching(system, "header")).toBe(system)
  })

  test("keeps stable header and anchors separate, joins the dynamic tail", () => {
    const system = ["header", "anchors", "env: model", "env: git"]
    expect(collapseSystemForCaching(system, "header")).toEqual(["header", "anchors", "env: model\nenv: git"])
  })

  test("drops empty dynamic parts", () => {
    const system = ["header", "anchors", "", ""]
    expect(collapseSystemForCaching(system, "header")).toEqual(["header", "anchors"])
  })

  test("does not reorder when a plugin changed the header", () => {
    const system = ["plugin-header", "anchors", "env"]
    expect(collapseSystemForCaching(system, "original-header")).toBe(system)
  })
})
