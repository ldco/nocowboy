import { describe, expect, test } from "bun:test"
import { Frontmatter } from "@/util/frontmatter"

describe("Frontmatter.parse", () => {
  test("parses YAML frontmatter and keeps the body", () => {
    const result = Frontmatter.parse("---\nname: demo\ndescription: a skill\n---\nBody text")
    expect(result.data).toEqual({ name: "demo", description: "a skill" })
    expect(result.content).toBe("Body text")
  })

  test("parses nested mappings, lists and unquoted colon values", () => {
    const result = Frontmatter.parse(
      ["---", "model: synthetic/hf:zai-org/GLM-4.7", "tools:", "  write: true", "groups: [read, edit]", "---", "x"].join("\n"),
    )
    expect(result.data.model).toBe("synthetic/hf:zai-org/GLM-4.7")
    expect(result.data.tools).toEqual({ write: true })
    expect(result.data.groups).toEqual(["read", "edit"])
    expect(result.content).toBe("x")
  })

  test("keeps an empty body and returns no data when there is no frontmatter", () => {
    expect(Frontmatter.parse("just text")).toEqual({ data: {}, content: "just text" })
    expect(Frontmatter.parse("# heading\n\ntext").data).toEqual({})
  })

  test("accepts an empty frontmatter block", () => {
    expect(Frontmatter.parse("---\n---\nbody")).toEqual({ data: {}, content: "body" })
  })

  test("strips a BOM and handles CRLF", () => {
    const result = Frontmatter.parse("\uFEFF---\r\nname: x\r\n---\r\nbody")
    expect(result.data).toEqual({ name: "x" })
    expect(result.content).toBe("body")
  })

  test("preserves block scalars", () => {
    const result = Frontmatter.parse("---\nstuff: >\n  line one\n  line two\n---\nbody")
    expect(result.data.stuff).toBe("line one line two\n")
  })

  test("throws on invalid YAML so callers can fall back", () => {
    expect(() => Frontmatter.parse("---\na: b: c\n---\nbody")).toThrow()
  })

  test("rejects a non-mapping frontmatter", () => {
    expect(() => Frontmatter.parse("---\n- one\n- two\n---\nbody")).toThrow()
  })

  test("treats an unterminated block as plain content", () => {
    const text = "---\nname: x\nbody without closing delimiter"
    expect(Frontmatter.parse(text)).toEqual({ data: {}, content: text })
  })
})

describe("Frontmatter.stringify", () => {
  test("round-trips data and content", () => {
    const data = { name: "demo", tools: { write: true }, groups: ["read", "edit"] }
    const text = Frontmatter.stringify("Body", data)
    expect(text.startsWith("---\n")).toBe(true)
    expect(text.endsWith("---\nBody")).toBe(true)
    expect(Frontmatter.parse(text)).toEqual({ data, content: "Body" })
  })

  test("round-trips empty content with a non-empty mapping", () => {
    expect(Frontmatter.parse(Frontmatter.stringify("", { customModes: [] })).data).toEqual({ customModes: [] })
  })
})
