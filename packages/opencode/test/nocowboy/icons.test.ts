import { afterEach, describe, expect, test } from "bun:test"
import {
  ICON_TIERS,
  configureIcons,
  detectIconTier,
  iconNames,
  icons,
  resolveIconTier,
} from "@/nocowboy/icons"

const PUA = /[\uE000-\uF8FF]/
const EMOJI = /[\u{1F000}-\u{1FAFF}]/u

afterEach(() => {
  configureIcons("auto", { TERM: "xterm-256color", LANG: "C.UTF-8" })
})

describe("icon tiers", () => {
  test("every tier defines every canonical icon", () => {
    const baseline = [...iconNames].sort()
    for (const [tier, set] of Object.entries(ICON_TIERS)) {
      expect(Object.keys(set).sort(), `${tier} keys`).toEqual(baseline)
    }
  })

  test("the ASCII tier contains only printable ASCII", () => {
    for (const [name, glyph] of Object.entries(ICON_TIERS.ascii)) {
      expect(glyph.length, name).toBeGreaterThan(0)
      for (const char of glyph) {
        const code = char.codePointAt(0)!
        expect(code, `${name} = ${JSON.stringify(glyph)}`).toBeGreaterThanOrEqual(0x20)
        expect(code, `${name} = ${JSON.stringify(glyph)}`).toBeLessThanOrEqual(0x7e)
      }
    }
  })

  test("the Unicode tier never uses Private Use Area or emoji codepoints", () => {
    for (const [name, glyph] of Object.entries(ICON_TIERS.unicode)) {
      expect(PUA.test(glyph), `${name} = ${JSON.stringify(glyph)}`).toBe(false)
      expect(EMOJI.test(glyph), `${name} = ${JSON.stringify(glyph)}`).toBe(false)
      expect(glyph.length, name).toBeGreaterThan(0)
    }
  })

  test("toolbar and navigation ASCII icons keep a fixed three-column shape", () => {
    for (const name of ["info", "roadmap", "files", "history", "commands", "settings", "lockClosed", "commit", "attach", "paste"] as const) {
      expect(ICON_TIERS.ascii[name]).toHaveLength(3)
    }
  })

  test("inline ASCII status indicators stay one column", () => {
    for (const name of ["check", "xmark", "staged", "unstaged", "clean", "pending", "foldOpen", "foldClosed"] as const) {
      expect(ICON_TIERS.ascii[name]).toHaveLength(1)
    }
  })
})

describe("tier detection", () => {
  test("a dumb or missing TERM falls back to ASCII", () => {
    expect(detectIconTier({ TERM: "dumb", LANG: "en_US.UTF-8" })).toBe("ascii")
    expect(detectIconTier({ LANG: "en_US.UTF-8" })).toBe("ascii")
  })

  test("a non-UTF-8 locale falls back to ASCII", () => {
    expect(detectIconTier({ TERM: "xterm-256color", LANG: "C" })).toBe("ascii")
    expect(detectIconTier({ TERM: "xterm-256color", LC_ALL: "POSIX" })).toBe("ascii")
  })

  test("a UTF-8 terminal uses the Unicode tier by default", () => {
    expect(detectIconTier({ TERM: "xterm-256color", LANG: "en_US.UTF-8" })).toBe("unicode")
    expect(detectIconTier({ TERM: "xterm-kitty", LC_ALL: "ru_RU.UTF-8" })).toBe("unicode")
  })

  test("auto never assumes a patched font on a recognised UTF-8 terminal", () => {
    const envs = [
      { TERM: "xterm-256color", LANG: "en_US.UTF-8", TERM_PROGRAM: "iTerm.app" },
      { TERM: "xterm-kitty", LANG: "C.UTF-8", KITTY_WINDOW_ID: "1" },
      { TERM: "xterm-256color", LANG: "en_US.UTF-8", WT_SESSION: "abc" },
      { TERM: "screen-256color", LANG: "en_US.UTF-8", SSH_CONNECTION: "1 2 3 4" },
    ]
    for (const env of envs) {
      expect(detectIconTier(env)).toBe("unicode")
      expect(resolveIconTier("auto", env)).toBe("unicode")
    }
  })

  test("the two glyphs older Nerd Font builds miss stay universal", () => {
    expect(PUA.test(ICON_TIERS.nerd.commit)).toBe(false)
    expect(PUA.test(ICON_TIERS.nerd.fileImport)).toBe(false)
  })

  test("an explicit preference always wins", () => {
    const dumb = { TERM: "dumb", LANG: "C" }
    expect(resolveIconTier("nerd", dumb)).toBe("nerd")
    expect(resolveIconTier("unicode", dumb)).toBe("unicode")
    expect(resolveIconTier("ascii", { TERM: "xterm-256color", LANG: "en_US.UTF-8" })).toBe("ascii")
  })
})

describe("the icons proxy", () => {
  test("reads the tier selected by configureIcons", () => {
    configureIcons("ascii")
    expect(icons.info).toBe("[i]")
    expect(icons.check).toBe("v")

    configureIcons("unicode")
    expect(icons.info).toBe("ℹ")
    expect(icons.check).toBe("✓")

    configureIcons("nerd")
    expect(icons.info).toBe("\uf05a")
    expect(icons.attach).toBe("\uf0c6")
  })

  test("auto resolves from the process environment", () => {
    configureIcons("auto", { TERM: "dumb", LANG: "en_US.UTF-8" })
    expect(icons.info).toBe("[i]")
    configureIcons("auto", { TERM: "xterm-256color", LANG: "en_US.UTF-8" })
    expect(icons.info).toBe("ℹ")
    expect(icons.flag).toBe("⚑")
    expect(icons.microphone).toBe("♫")
  })
})
