import { describe, expect, test } from "bun:test"
import { isPlaceholderLiteral, matchRegexInCode } from "../../../../src/nocowboy/audit/languages/matcher"

const THROW = /\bthrow\s+(?:["'`]|\d)/g
const EVAL = /\beval\s*\(|new\s+Function\s*\(/g

describe("matchRegexInCode", () => {
  test("flags real throw literals and eval calls", () => {
    expect(matchRegexInCode('function f() {\n  throw "boom"\n}\n', THROW)).toHaveLength(1)
    expect(matchRegexInCode("const value = eval(input)\n", EVAL)).toHaveLength(1)
  })

  test("a quoted sample is documentation, not a defect", () => {
    const source = ["const lines = [", "  \"  if (!record) throw 'not found'\",", "  \"  return eval(expression)\",", "]", ""].join("\n")
    expect(matchRegexInCode(source, THROW)).toHaveLength(0)
    expect(matchRegexInCode(source, EVAL)).toHaveLength(0)
  })

  test("comments and regex bodies are not code", () => {
    expect(matchRegexInCode('// throw "boom"\nconst x = 1\n', THROW)).toHaveLength(0)
    expect(matchRegexInCode(`const re = /[\"']/; throw "boom"\n`, THROW)).toHaveLength(1)
  })

  test("template interpolation is code, literal text is not", () => {
    expect(matchRegexInCode("const t = `eval(1)`\n", EVAL)).toHaveLength(0)
    expect(matchRegexInCode('const t = `x ${eval("1")} y`\n', EVAL)).toHaveLength(1)
  })

  test("an apostrophe in JSX text does not mask the next line", () => {
    // The lexer is not JSX-aware: this apostrophe opens a "string". It must end
    // at the newline, not swallow the executable line below it.
    const source = "const a = <p>don't</p>\nconst f = eval(x)\n"
    expect(matchRegexInCode(source, EVAL)).toHaveLength(1)
  })
})

describe("isPlaceholderLiteral", () => {
  test("recognizes placeholder credentials", () => {
    for (const line of ['options.apiKey = "anonymous"', 'apiKey: "public"', "password: 'changeme'"]) {
      expect(isPlaceholderLiteral(line)).toBe(true)
    }
  })

  test("does not hide a credential-shaped literal", () => {
    expect(isPlaceholderLiteral("apiKey: 'sk_live_51H8Q2eZvKYlo2C'")).toBe(false)
    expect(isPlaceholderLiteral("password: 'hunter2hunter2'")).toBe(false)
  })
})
