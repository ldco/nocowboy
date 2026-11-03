import { describe, expect, test } from "bun:test"
import { flatFooter, optionDescription, safeText } from "@tui/ui/dialog-select-text"

/**
 * The palette printed "undefined" after every command label because the option
 * description was interpolated with `String(undefined)`. These helpers own that
 * boundary, so the regression is pinned here rather than in a rendered frame.
 */
describe("dialog-select text guards", () => {
  test("an absent value renders as nothing, never as a leak artifact", () => {
    for (const value of [undefined, null, "", "   ", "undefined", "null", "NaN", "[object Object]"]) {
      expect(safeText(value)).toBeUndefined()
    }
  })

  test("a real string passes through untouched", () => {
    expect(safeText("Поделиться сессией")).toBe("Поделиться сессией")
    expect(safeText("openai/gpt-5")).toBe("openai/gpt-5")
  })

  test("non-strings are not coerced", () => {
    let obj: unknown = { toString: () => "text" }
    expect(safeText(obj)).toBeUndefined()
    expect(safeText(42)).toBeUndefined()
  })

  test("the description is hidden when absent or equal to the group", () => {
    expect(optionDescription(undefined, "Сессия")).toBeUndefined()
    expect(optionDescription("", "Сессия")).toBeUndefined()
    expect(optionDescription("Сессия", "Сессия")).toBeUndefined()
    expect(optionDescription("переключить модель", "Сессия")).toBe("переключить модель")
    expect(optionDescription("Сессия", undefined)).toBe("Сессия")
  })

  test("the flat footer falls back to the group, then to the shortcut", () => {
    expect(flatFooter("Сессия", "ctrl+x s")).toBe("Сессия")
    expect(flatFooter(undefined, "ctrl+x s")).toBe("ctrl+x s")
    expect(flatFooter(undefined, undefined)).toBeUndefined()
    // JSX footers cannot be expressed as text; the flat footer ignores them.
    expect(flatFooter(undefined, { toString: () => "[object Object]" })).toBeUndefined()
  })
})
