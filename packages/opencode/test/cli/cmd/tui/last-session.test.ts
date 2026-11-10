import { describe, expect, it } from "bun:test"
import fs from "fs"
import os from "os"
import path from "path"
import {
  LastSession,
  pickResumeSession,
  read,
  remember,
  flush,
  currentSession,
  write,
} from "../../../../src/nocowboy/cli/cmd/tui/last-session"

function tempFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nc-last-session-")), "last-session")
}

function session(id: string, updated: number, parentID?: string) {
  return { id, parentID, time: { updated } }
}

describe("last-session file", () => {
  it("round-trips an id and trims the newline", () => {
    const file = tempFile()
    write("ses_a", file)
    expect(read(file)).toBe("ses_a")
    expect(fs.readFileSync(file, "utf8")).toBe("ses_a\n")
  })

  it("returns undefined for a missing or empty file instead of throwing", () => {
    const file = tempFile()
    expect(read(file)).toBeUndefined()
    write("   ", file)
    expect(read(file)).toBeUndefined()
  })

  it("flushes the remembered session even without a second write", () => {
    const file = tempFile()
    remember("ses_b", file)
    fs.rmSync(file)
    flush(file)
    expect(read(file)).toBe("ses_b")
  })

  it("keeps the memory value across writes and exposes it", () => {
    const file = tempFile()
    remember("ses_c", file)
    expect(currentSession()).toBe("ses_c")
  })

  it("does not record an undefined session", () => {
    const file = tempFile()
    remember("ses_d", file)
    remember(undefined, file)
    expect(read(file)).toBe("ses_d")
  })
})

describe("pickResumeSession", () => {
  it("prefers the remembered session over the most recently updated one", () => {
    const picked = pickResumeSession({
      sessions: [session("ses_old", 100), session("ses_new", 900)],
      lastSession: "ses_old",
    })
    expect(picked).toBe("ses_old")
  })

  it("falls back to the most recently updated root session", () => {
    const picked = pickResumeSession({
      sessions: [session("ses_old", 100), session("ses_new", 900)],
      lastSession: undefined,
    })
    expect(picked).toBe("ses_new")
  })

  it("ignores a remembered session that no longer exists", () => {
    const picked = pickResumeSession({
      sessions: [session("ses_new", 500)],
      lastSession: "ses_deleted",
    })
    expect(picked).toBe("ses_new")
  })

  it("never resumes a child session", () => {
    const picked = pickResumeSession({
      sessions: [session("ses_child", 900, "ses_root"), session("ses_root", 100)],
      lastSession: "ses_child",
    })
    expect(picked).toBe("ses_root")
  })

  it("returns undefined for an empty session list", () => {
    expect(pickResumeSession({ sessions: [], lastSession: "ses_a" })).toBeUndefined()
  })

  it("keeps two tabs apart: distinct remembered ids resolve to distinct sessions", () => {
    const sessions = [session("ses_tab_a", 100), session("ses_tab_b", 200)]
    const tabA = pickResumeSession({ sessions, lastSession: "ses_tab_a" })
    const tabB = pickResumeSession({ sessions, lastSession: "ses_tab_b" })
    expect(tabA).toBe("ses_tab_a")
    expect(tabB).toBe("ses_tab_b")
    expect(tabA).not.toBe(tabB)
  })

  it("is exposed on the namespace", () => {
    expect(LastSession.pickResumeSession).toBe(pickResumeSession)
  })
})
