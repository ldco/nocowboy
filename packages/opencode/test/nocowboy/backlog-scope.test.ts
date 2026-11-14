import { describe, expect, it } from "bun:test"
import {
  formatBacklogImportRequest,
  formatBacklogScope,
  isReleaseFolderName,
  parseBacklogImportRequest,
  parseBacklogScope,
} from "@/nocowboy/roadmap/backlog-scope"

describe("backlog import scope", () => {
  it("round-trips every scope through the RPC argument", () => {
    for (const scope of [
      { kind: "all" as const },
      { kind: "files" as const },
      { kind: "dir" as const, name: "1.12.0" },
    ]) {
      expect(parseBacklogScope(formatBacklogScope(scope))).toEqual(scope)
    }
  })

  it("treats a missing or unknown argument as import everything", () => {
    expect(parseBacklogScope(undefined)).toEqual({ kind: "all" })
    expect(parseBacklogScope("")).toEqual({ kind: "all" })
    expect(parseBacklogScope("whatever")).toEqual({ kind: "all" })
    expect(parseBacklogScope("dir:")).toEqual({ kind: "all" })
  })

  it("round-trips the scope together with its human approval", () => {
    const token = "a".repeat(64)
    expect(parseBacklogImportRequest(formatBacklogImportRequest({ kind: "all" }, token))).toEqual({
      scope: { kind: "all" },
      approval: token,
    })
    expect(parseBacklogImportRequest(formatBacklogImportRequest({ kind: "dir", name: "4.7.0" }, token))).toEqual({
      scope: { kind: "dir", name: "4.7.0" },
      approval: token,
    })
  })

  it("never invents an approval the caller did not send", () => {
    expect(parseBacklogImportRequest(undefined).approval).toBeUndefined()
    expect(parseBacklogImportRequest("all").approval).toBeUndefined()
    expect(parseBacklogImportRequest("all approval:").approval).toBeUndefined()
    expect(parseBacklogImportRequest("approval:deadbeef")).toEqual({
      scope: { kind: "all" },
      approval: "deadbeef",
    })
  })

  it("recognizes only version folders as releases", () => {
    expect(isReleaseFolderName("1.12.0")).toBe(true)
    expect(isReleaseFolderName("v1.12.0")).toBe(true)
    expect(isReleaseFolderName("1.12.0-rc.1")).toBe(true)
    expect(isReleaseFolderName("notes")).toBe(false)
    expect(isReleaseFolderName("working")).toBe(false)
  })
})
