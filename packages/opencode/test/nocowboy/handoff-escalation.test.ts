import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SQLiteBackend } from "../../../nutausik/src/backend/database"
import * as escalation from "../../../nutausik/src/service/escalation"
import { handoffLoad, handoffSave } from "../../../nutausik/src/service/handoff"

let dir: string
let be: SQLiteBackend

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "handoff-escalation-test-"))
  be = new SQLiteBackend(join(dir, "nutausik.db"))
})

afterEach(() => {
  be.close()
  rmSync(dir, { recursive: true, force: true })
})

function saveHandoff(sessionID: string): void {
  handoffSave(be, {
    session_id: sessionID,
    summary: "worker stopped on a blocker",
    state: { task: "severity-escalation-routing" },
    created_at: new Date().toISOString(),
  })
}

type LoadedHandoff = {
  session_id?: string
  summary?: string
  escalations?: Array<{ id: string; severity: string; reason: string }>
  open_escalations?: number
}

describe("handoff includes open escalations", () => {
  test("attaches open escalations to the session handoff", () => {
    saveHandoff("session-1")
    const open = escalation.escalationCreate(be, {
      severity: "P0",
      agent: "worker",
      taskID: "severity-escalation-routing",
      reason: "Missing production credentials",
    })
    const acked = escalation.escalationCreate(be, { severity: "P2", agent: "worker", reason: "Docs drift" })
    escalation.escalationAck(be, acked.id)

    const loaded = JSON.parse(handoffLoad(be, "session-1")) as LoadedHandoff
    expect(loaded.session_id).toBe("session-1")
    expect(loaded.summary).toBe("worker stopped on a blocker")
    expect(loaded.open_escalations).toBe(1)
    expect(loaded.escalations).toHaveLength(1)
    expect(loaded.escalations?.[0]).toMatchObject({ id: open.id, severity: "P0", reason: "Missing production credentials" })
  })

  test("the latest handoff carries the open escalations too", () => {
    saveHandoff("session-1")
    escalation.escalationCreate(be, { severity: "P1", agent: "worker", reason: "Needs review" })

    const loaded = JSON.parse(handoffLoad(be)) as LoadedHandoff
    expect(loaded.open_escalations).toBe(1)
    expect(loaded.escalations?.[0]?.severity).toBe("P1")
  })

  test("a missing handoff still reports open escalations instead of hiding them", () => {
    escalation.escalationCreate(be, { severity: "P0", agent: "worker", reason: "No handoff was ever saved" })

    const loaded = JSON.parse(handoffLoad(be, "never-saved")) as LoadedHandoff
    expect(loaded.escalations).toHaveLength(1)
    expect(loaded.escalations?.[0]?.severity).toBe("P0")
  })

  test("with no handoff and no escalations the plain message is kept", () => {
    expect(handoffLoad(be, "never-saved")).toBe("No handoff found for session 'never-saved'.")
  })
})
