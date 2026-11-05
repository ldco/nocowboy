import { describe, expect, test } from "bun:test"
import * as Selection from "@/cli/cmd/tui/util/selection"

const toast = { show() {}, error() {} }

describe("Selection.copy", () => {
  test("a plain click with an empty selection clears the highlight", () => {
    let cleared = 0
    const renderer = {
      getSelection: () => ({ getSelectedText: () => "", selectedRenderables: [] }),
      clearSelection: () => {
        cleared++
      },
    }
    expect(Selection.copy(renderer as never, toast)).toBe(false)
    expect(cleared).toBe(1)
  })

  test("no selection is a no-op", () => {
    let cleared = 0
    const renderer = {
      getSelection: () => null,
      clearSelection: () => {
        cleared++
      },
    }
    expect(Selection.copy(renderer as never, toast)).toBe(false)
    expect(cleared).toBe(0)
  })
})
