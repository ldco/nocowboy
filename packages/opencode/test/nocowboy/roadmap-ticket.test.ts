/**
 * Ticket files behind the Roadmap tab.
 *
 * The resolver is deliberately ordered (source → canonical → recursive
 * backlog) and `readTicket` distinguishes missing from empty. These tests pin
 * that contract on a real temporary directory; the Editor depends on it to
 * decide between "create" and "edit".
 */
import { describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import {
  createTicketFile,
  formatTicketDate,
  isSafeTicketID,
  readTicket,
  resolveTicketPath,
  ticketMeta,
  toOrigin,
} from "@/nocowboy/plugins/roadmap-ticket"

function writeRoadmap(root: string, features: unknown[]) {
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ features }) + "\n")
}

function writeFile(root: string, relative: string, content: string) {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

describe("resolveTicketPath", () => {
  test("a feature's source wins over the canonical doc", async () => {
    await using tmp = await tmpdir()
    writeRoadmap(tmp.path, [
      { id: "f1", status: "planned", source: "docs/backlog/working/f1-original.md" },
    ])
    writeFile(tmp.path, "docs/backlog/working/f1-original.md", "# original")
    writeFile(tmp.path, "docs/features/f1.md", "# canonical")

    expect(resolveTicketPath(tmp.path, "f1")).toBe(
      path.join(tmp.path, "docs/backlog/working/f1-original.md"),
    )
  })

  test("the canonical docs/features file is second", async () => {
    await using tmp = await tmpdir()
    writeRoadmap(tmp.path, [{ id: "f2", status: "planned" }])
    writeFile(tmp.path, "docs/features/f2.md", "# canonical")

    expect(resolveTicketPath(tmp.path, "f2")).toBe(path.join(tmp.path, "docs/features/f2.md"))
  })

  test("a recursive backlog lookup is the last resort", async () => {
    await using tmp = await tmpdir()
    writeRoadmap(tmp.path, [{ id: "f3", status: "planned" }])
    writeFile(tmp.path, "docs/backlog/finished/1.0.0/f3.md", "# archived")

    expect(resolveTicketPath(tmp.path, "f3")).toBe(
      path.join(tmp.path, "docs/backlog/finished/1.0.0/f3.md"),
    )
  })

  test("an unsafe id never resolves a path", async () => {
    await using tmp = await tmpdir()
    writeRoadmap(tmp.path, [{ id: "../escape" }])
    expect(isSafeTicketID("../escape")).toBe(false)
    expect(resolveTicketPath(tmp.path, "../escape")).toBeUndefined()
    expect(resolveTicketPath(tmp.path, "a/b")).toBeUndefined()
    expect(resolveTicketPath(tmp.path, "x.lock")).toBeUndefined()
  })
})

describe("readTicket", () => {
  test("a missing ticket reports the canonical path to create", async () => {
    await using tmp = await tmpdir()
    writeRoadmap(tmp.path, [{ id: "gone" }])

    const result = await readTicket(tmp.path, "gone")
    expect(result.status).toBe("missing")
    expect(result.expected).toBe(path.join("docs", "features", "gone.md"))
  })

  test("an existing but empty ticket is empty, not missing", async () => {
    await using tmp = await tmpdir()
    writeFile(tmp.path, "docs/features/blank.md", "   \n")

    const result = await readTicket(tmp.path, "blank")
    expect(result.status).toBe("empty")
    expect(result.relative).toBe(path.join("docs", "features", "blank.md"))
  })

  test("a ticket keeps its markdown and reports file timestamps", async () => {
    await using tmp = await tmpdir()
    const body = "# Ticket\n\nBody line\n"
    writeFile(tmp.path, "docs/features/full.md", body)

    const result = await readTicket(tmp.path, "full")
    expect(result.status).toBe("ok")
    expect(result.content).toBe(body)
    expect(result.created).toBeTruthy()
    expect(result.updated).toBeTruthy()
  })
})

describe("createTicketFile", () => {
  test("creates the canonical file with the roadmap title", async () => {
    await using tmp = await tmpdir()
    writeRoadmap(tmp.path, [{ id: "new-one", title: "New one", status: "in_progress" }])

    const result = await createTicketFile(tmp.path, "new-one", {
      title: "New one",
      status: "in_progress",
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.path).toBe(path.join(tmp.path, "docs", "features", "new-one.md"))
    const text = readFileSync(result.path, "utf8")
    expect(text).toContain("# New one")
    expect(text).toContain("Status: in_progress")
  })

  test("never overwrites an existing ticket", async () => {
    await using tmp = await tmpdir()
    writeFile(tmp.path, "docs/features/keep.md", "keep me")

    const result = await createTicketFile(tmp.path, "keep", {})
    expect(result.ok).toBe(false)
    expect(readFileSync(path.join(tmp.path, "docs", "features", "keep.md"), "utf8")).toBe("keep me")
  })
})

describe("ticket metadata", () => {
  test("roadmap status and review dates win; file mtime is a fallback", async () => {
    await using tmp = await tmpdir()
    writeRoadmap(tmp.path, [
      {
        id: "meta",
        title: "Meta ticket",
        status: "in_review",
        agent: "worker-1",
        review: { started_at: "2026-01-02T03:04:05.000Z" },
      },
    ])
    writeFile(tmp.path, "docs/features/meta.md", "# Meta\n")

    const ticket = await readTicket(tmp.path, "meta")
    const meta = ticketMeta(tmp.path, "meta", ticket)
    expect(meta.title).toBe("Meta ticket")
    expect(meta.status).toBe("in_review")
    expect(meta.agent).toBe("worker-1")
    expect(meta.created).toBe("2026-01-02T03:04:05.000Z")
    expect(meta.updated).toBe(ticket.updated)

    const origin = toOrigin(tmp.path, "meta", ticket)
    expect(origin).toMatchObject({ kind: "ticket", id: "meta", status: "in_review" })
    expect(origin.missing).toBeUndefined()
  })

  test("formatTicketDate renders the short form and passes junk through", () => {
    expect(formatTicketDate(new Date(2026, 10, 4).toISOString())).toBe("04.11.26")
    expect(formatTicketDate("not-a-date")).toBe("not-a-date")
    expect(formatTicketDate(undefined)).toBeUndefined()
  })
})
