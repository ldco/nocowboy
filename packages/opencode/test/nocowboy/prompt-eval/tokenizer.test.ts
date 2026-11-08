import { describe, expect, test } from "bun:test"
import { PromptTokenizer } from "../../../src/nocowboy/prompt-eval/tokenizer"

describe("PromptTokenizer", () => {
  test("is deterministic and documented", () => {
    expect(PromptTokenizer.method).toBe("nocowboy-token-estimate-v1")
    expect(PromptTokenizer.description).toContain("round(UTF-16 string length / 4)")
  })

  test("counts empty input as zero", () => {
    expect(PromptTokenizer.count("")).toBe(0)
    expect(PromptTokenizer.count(undefined)).toBe(0)
    expect(PromptTokenizer.count(null)).toBe(0)
  })

  test("counts length/4 rounded", () => {
    expect(PromptTokenizer.count("abcd")).toBe(1)
    expect(PromptTokenizer.count("abcde")).toBe(1)
    expect(PromptTokenizer.count("a".repeat(10))).toBe(3)
  })

  test("is stable across calls", () => {
    const text = "Read a file or directory from the local filesystem."
    const first = PromptTokenizer.count(text)
    for (let i = 0; i < 5; i++) expect(PromptTokenizer.count(text)).toBe(first)
  })

  test("countAll sums parts", () => {
    expect(PromptTokenizer.countAll(["abcd", "efghijkl", undefined])).toBe(1 + 2)
  })
})
