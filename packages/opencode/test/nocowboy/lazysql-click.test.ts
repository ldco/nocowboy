import { describe, expect, test } from "bun:test"
import { lazysqlClickKey } from "@/nocowboy/terminal/lazysql"

const button = (label: string, line = `║│    ${label}   │ ║`) => ({
  line,
  above: "║┌──────────┐ ║",
  below: "║└──────────┘ ║",
  x: line.indexOf(label) + Math.floor(label.length / 2),
})

describe("lazysqlClickKey", () => {
  test("maps the connection-manager buttons to their shortcuts", () => {
    expect(lazysqlClickKey(button("New"))).toBe("n")
    expect(lazysqlClickKey(button("Connect"))).toBe("c")
    expect(lazysqlClickKey(button("Edit"))).toBe("e")
    expect(lazysqlClickKey(button("Delete"))).toBe("d")
    expect(lazysqlClickKey(button("Quit"))).toBe("q")
  })

  test("maps form buttons to function keys and escape", () => {
    expect(lazysqlClickKey(button("Save"))).toBe("\x1bOP")
    expect(lazysqlClickKey(button("Test"))).toBe("\x1bOQ")
    expect(lazysqlClickKey(button("Cancel"))).toBe("\x1b")
  })

  test("does not fire on a data row that merely contains a label", () => {
    expect(
      lazysqlClickKey({
        line: "│ New user │",
        above: "│ id │ name │",
        below: "│ 1  │ bob  │",
        x: 2,
      }),
    ).toBeUndefined()
  })

  test("a shared button row picks the label under the click, not the first label", () => {
    const line = "║│ F1 Save │ │ F2 Test │ │ F3 Connect │ ║ Esc Cancel ║"
    const cancel = line.indexOf("Cancel") + 3
    expect(lazysqlClickKey({ ...button("Cancel"), line, x: cancel })).toBe("\x1b")
    const save = line.indexOf("Save") + 2
    expect(lazysqlClickKey({ ...button("Save"), line, x: save })).toBe("\x1bOP")
  })
})
