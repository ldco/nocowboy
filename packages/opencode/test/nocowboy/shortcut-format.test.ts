/**
 * Shortcut text is a rendering boundary, not a keymap detail.
 *
 * The keymap exposes a binding's `sequence` as parsed objects; a caller that
 * interpolates it into a template prints `[object Object]`. These tests pin the
 * formatter's contract for every shape that reaches a render site.
 */
import { describe, expect, test } from "bun:test"
import { createTestKeymap } from "@opentui/keymap/testing"
import { formatShortcut } from "@/nocowboy/util/shortcut-format"

describe("formatShortcut", () => {
  test("formats a plain key as an upper-case label", () => {
    expect(formatShortcut("v")).toBe("V")
    expect(formatShortcut("a")).toBe("A")
    expect(formatShortcut("7")).toBe("7")
  })

  test("formats modifier combinations", () => {
    expect(formatShortcut("ctrl+v")).toBe("Ctrl+V")
    expect(formatShortcut("shift+return")).toBe("Shift+Enter")
    expect(formatShortcut("alt+left")).toBe("Alt+←")
    expect(formatShortcut({ ctrl: true, key: "v" })).toBe("Ctrl+V")
    expect(formatShortcut({ ctrl: true, name: "v" })).toBe("Ctrl+V")
  })

  test("formats special keys", () => {
    expect(formatShortcut("escape")).toBe("Esc")
    expect(formatShortcut("space")).toBe("Пробел")
    expect(formatShortcut("enter")).toBe("Enter")
    expect(formatShortcut("pageup")).toBe("PgUp")
    expect(formatShortcut("f1")).toBe("F1")
  })

  test("formats a space-separated leader sequence", () => {
    expect(formatShortcut("ctrl+x n")).toBe("Ctrl+X N")
    expect(formatShortcut("ctrl+x,ctrl+shift+n")).toBe("Ctrl+X, Ctrl+Shift+N")
  })

  test("formats the array shape the keymap actually returns", () => {
    const harness = createTestKeymap({ defaultKeys: true })
    try {
      const dispose = harness.keymap.registerLayer({
        bindings: [{ key: "ctrl+v", cmd: "prompt.paste" }],
        commands: [{ name: "prompt.paste", run() {} }],
      } as never)
      const binding = harness.keymap
        .getCommandBindings({ visibility: "registered", commands: ["prompt.paste"] })
        .get("prompt.paste")?.[0]

      // This is the bug: `sequence` is an object array, not a string.
      expect(Array.isArray(binding?.sequence)).toBe(true)
      expect(typeof binding?.sequence).toBe("object")
      expect(formatShortcut(binding?.sequence)).toBe("Ctrl+V")
      expect(formatShortcut(binding)).toBe("Ctrl+V")

      dispose()
    } finally {
      harness.cleanup()
    }
  })

  test("never prints a stringification artifact", () => {
    for (const value of [undefined, null, {}, { unexpected: true }, [], ["undefined"], 42, true]) {
      expect(formatShortcut(value)).toBe("")
    }
    expect(formatShortcut("undefined")).toBe("")
    expect(formatShortcut("null")).toBe("")
    expect(formatShortcut("[object Object]")).toBe("")
    expect(formatShortcut({ toString: () => "[object Object]" })).toBe("")
  })
})
