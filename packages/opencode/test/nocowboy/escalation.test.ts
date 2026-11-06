import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SQLiteBackend } from "../../../nutausik/src/backend/database"
import * as escalation from "../../../nutausik/src/service/escalation"

let dir: string
let be: SQLiteBackend

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "escalation-test-"))
  be = new SQLiteBackend(join(dir, "nutausik.db"))
})

afterEach(() => {
  be.close()
  rmSync(dir, { recursive: true, force: true })
})

describe("escalation create / read back", () => {
  test("persists severity, source, reason and target", () => {
    const created = escalation.escalationCreate(be, {
      severity: "P1",
      agent: "worker",
      taskID: "severity-escalation-routing",
      reason: "Needs a product decision on the retry budget",
      target: "reviewer",
    })

    expect(created.id).toBeTruthy()
    expect(created.severity).toBe("P1")
    expect(created.source).toEqual({ agent: "worker", taskID: "severity-escalation-routing" })
    expect(created.reason).toBe("Needs a product decision on the retry budget")
    expect(created.target).toBe("reviewer")
    expect(created.channel).toBe("review")
    expect(created.blocking).toBe(false)
    expect(created.ack).toBe(false)
    expect(created.ackedAt).toBeNull()

    const read = escalation.escalationGet(be, created.id)
    expect(read).toEqual(created)
  })

  test("keeps taskID null when the escalation has no work item", () => {
    const created = escalation.escalationCreate(be, {
      severity: "P2",
      agent: "auto",
      reason: "Docs drift noticed",
    })
    expect(created.source.taskID).toBeNull()
    expect(created.target).toBe("backlog")
  })

  test("rejects an invalid severity", () => {
    expect(() =>
      escalation.escalationCreate(be, { severity: "P9", agent: "worker", reason: "nope" }),
    ).toThrow(/Invalid escalation severity/)
  })

  test("rejects an empty reason", () => {
    expect(() => escalation.escalationCreate(be, { severity: "P1", agent: "worker", reason: "   " })).toThrow(
      /reason is required/i,
    )
  })

  test("rejects an empty source agent", () => {
    expect(() => escalation.escalationCreate(be, { severity: "P1", agent: " ", reason: "blocked" })).toThrow(
      /agent is required/i,
    )
  })
})

describe("severity routing — three branches", () => {
  test("P0 wakes the human with a blocking route", () => {
    expect(escalation.routeEscalation("P0")).toEqual({
      severity: "P0",
      channel: "human",
      blocking: true,
      target: "human",
    })

    const created = escalation.escalationCreate(be, { severity: "P0", agent: "worker", reason: "Missing access" })
    expect(created.channel).toBe("human")
    expect(created.blocking).toBe(true)
    expect(created.target).toBe("human")
  })

  test("P1 queues for review without blocking", () => {
    expect(escalation.routeEscalation("P1")).toEqual({
      severity: "P1",
      channel: "review",
      blocking: false,
      target: "reviewer",
    })

    const created = escalation.escalationCreate(be, { severity: "P1", agent: "worker", reason: "Review next step" })
    expect(created.channel).toBe("review")
    expect(created.blocking).toBe(false)
  })

  test("P2 records to the backlog without interrupting", () => {
    expect(escalation.routeEscalation("P2")).toEqual({
      severity: "P2",
      channel: "backlog",
      blocking: false,
      target: "backlog",
    })

    const created = escalation.escalationCreate(be, { severity: "P2", agent: "worker", reason: "Nice-to-have" })
    expect(created.channel).toBe("backlog")
    expect(created.blocking).toBe(false)
  })

  test("open escalations are ordered most severe first", () => {
    escalation.escalationCreate(be, { severity: "P2", agent: "worker", reason: "later" })
    escalation.escalationCreate(be, { severity: "P0", agent: "worker", reason: "now" })
    escalation.escalationCreate(be, { severity: "P1", agent: "worker", reason: "soon" })

    expect(escalation.escalationOpen(be).map((item) => item.severity)).toEqual(["P0", "P1", "P2"])
  })
})

describe("ack", () => {
  test("clears an escalation and is idempotent", () => {
    const created = escalation.escalationCreate(be, { severity: "P1", agent: "worker", reason: "queue me" })

    const first = escalation.escalationAck(be, created.id)
    expect(first.alreadyAcked).toBe(false)
    expect(first.escalation.ack).toBe(true)
    expect(first.escalation.ackedAt).toBeTruthy()

    const second = escalation.escalationAck(be, created.id)
    expect(second.alreadyAcked).toBe(true)
    expect(second.escalation.ackedAt).toBe(first.escalation.ackedAt)
    expect(escalation.escalationOpen(be)).toHaveLength(0)
    expect(escalation.escalationList(be, { includeAcked: true })).toHaveLength(1)
  })

  test("throws for an unknown escalation", () => {
    expect(() => escalation.escalationAck(be, "missing")).toThrow(/not found/)
  })
})
