import { describe, expect, test } from "bun:test"
import { Terminal } from "@xterm/headless"
import { paletteColor, snapshot } from "@/nocowboy/terminal/buffer"

async function feed(term: Terminal, data: string) {
  return new Promise<void>((resolve) => term.write(data, resolve))
}

function text(lines: ReturnType<typeof snapshot>) {
  return lines.map((line) => line.map((segment) => segment.text).join("")).join("\n")
}

describe("paletteColor", () => {
  test("maps the 16 ANSI colours", () => {
    expect(paletteColor(1)).toBe("#cd3131")
    expect(paletteColor(4)).toBe("#2472c8")
    expect(paletteColor(15)).toBe("#ffffff")
  })

  test("maps the 6x6x6 cube and greys", () => {
    expect(paletteColor(16)).toBe("#000000")
    expect(paletteColor(196)).toBe("#ff0000")
    expect(paletteColor(231)).toBe("#ffffff")
    expect(paletteColor(232)).toBe("#080808")
    expect(paletteColor(255)).toBe("#eeeeee")
  })
})

describe("snapshot", () => {
  test("keeps text and SGR foreground colours", async () => {
    const term = new Terminal({ cols: 40, rows: 3, scrollback: 0, allowProposedApi: true })
    await feed(term, "\x1b[31mred\x1b[0m plain")
    const lines = snapshot(term, 3, { cursor: false })
    expect(text(lines)).toContain("red plain")
    const red = lines[0]!.find((segment) => segment.text.includes("red"))
    expect(red?.style.fg).toBe("#cd3131")
    const plain = lines[0]!.find((segment) => segment.text.includes("plain"))
    expect(plain?.style.fg).toBeUndefined()
    term.dispose()
  })

  test("supports 256-colour and true-colour cells", async () => {
    const term = new Terminal({ cols: 40, rows: 3, scrollback: 0, allowProposedApi: true })
    await feed(term, "\x1b[38;5;196mX\x1b[38;2;1;2;3mY")
    const line = snapshot(term, 1, { cursor: false })[0]!
    expect(line[0]!.style.fg).toBe("#ff0000")
    expect(line[1]!.style.fg).toBe("#010203")
    term.dispose()
  })

  test("carries background, bold and underline attributes", async () => {
    const term = new Terminal({ cols: 40, rows: 3, scrollback: 0, allowProposedApi: true })
    await feed(term, "\x1b[44;1;4mA")
    const style = snapshot(term, 1, { cursor: false })[0]![0]!.style
    expect(style.bg).toBe("#2472c8")
    expect(style.bold).toBe(true)
    expect(style.underline).toBe(true)
    term.dispose()
  })

  test("merges adjacent cells with the same style", async () => {
    const term = new Terminal({ cols: 40, rows: 3, scrollback: 0, allowProposedApi: true })
    await feed(term, "abc\x1b[31mdef")
    const line = snapshot(term, 1, { cursor: false })[0]!
    expect(line).toHaveLength(2)
    expect(line[0]!.text).toBe("abc")
    expect(line[1]!.text).toBe("def")
    term.dispose()
  })

  test("renders the active alternate screen", async () => {
    const term = new Terminal({ cols: 40, rows: 3, scrollback: 0, allowProposedApi: true })
    await feed(term, "normal")
    await feed(term, "\x1b[?1049h\x1b[HALT")
    const alt = text(snapshot(term, 3, { cursor: false }))
    expect(alt).toContain("ALT")
    expect(alt).not.toContain("normal")
    term.dispose()
  })

  test("newlines land on successive rows", async () => {
    const term = new Terminal({ cols: 40, rows: 3, scrollback: 0, allowProposedApi: true })
    await feed(term, "one\r\ntwo")
    const lines = snapshot(term, 3, { cursor: false })
    expect(text(lines).split("\n")[0]).toBe("one")
    expect(text(lines).split("\n")[1]).toBe("two")
    term.dispose()
  })
})

describe("cursor", () => {
  test("marks the cursor cell so the embedded terminal has a visible caret", async () => {
    const term = new Terminal({ cols: 10, rows: 2, scrollback: 0, allowProposedApi: true })
    await feed(term, "ab")
    const line = snapshot(term, 1)[0]!
    const last = line[line.length - 1]!
    expect(last.text).toBe(" ")
    expect(last.style.reverse).toBe(true)
    term.dispose()
  })
})

describe("mouse modes", () => {
  test("xterm reports the tracking mode enabled by the child", async () => {
    const term = new Terminal({ cols: 20, rows: 5, scrollback: 0, allowProposedApi: true })
    expect(term.modes.mouseTrackingMode).toBe("none")
    await feed(term, "\x1b[?1000h")
    expect(term.modes.mouseTrackingMode).not.toBe("none")
    await feed(term, "\x1b[?1002h")
    expect(term.modes.mouseTrackingMode).toBe("drag")
    term.dispose()
  })
})
