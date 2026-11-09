import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding, type AuditFinding, type FindingInput } from "../../../src/nocowboy/audit/finding"
import { promoteConfirmedFindings } from "../../../src/nocowboy/audit/tickets"
import {
  AUDIT_TRIAGE_PATH,
  TriageSession,
  buildTriage,
  groupTriage,
  ineligibleReason,
  isValidExpiry,
  latestAuditFindings,
  parseTriageState,
  renderTriageDetail,
  renderTriageScreen,
  type TriageResult,
} from "../../../src/nocowboy/audit/triage"

const roots: string[] = []

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-audit-triage-"))
  roots.push(dir)
  return dir
}

function finding(overrides: Partial<FindingInput> = {}): AuditFinding {
  return createFinding({
    language: "typescript",
    ruleId: "quality-ratchet/as-any",
    ruleVersion: "1.0.0",
    severity: "warning",
    confidence: "confirmed",
    detector: "deterministic",
    path: "packages/opencode/src/foo.ts",
    line: 10,
    evidence: ["as any at packages/opencode/src/foo.ts:10"],
    repro: "bun scripts/quality-ratchet.ts",
    message: "Type escape hatch as any",
    symbol: "Foo.bar",
    ...overrides,
  })
}

/** A roadmap the triage must never edit; returns its exact bytes. */
function writeRoadmap(dir: string): string {
  mkdirSync(join(dir, "docs"), { recursive: true })
  const text = JSON.stringify({ versions: [{ tag: "v1.27.0" }], features: [] }, null, 2) + "\n"
  writeFileSync(join(dir, "docs/roadmap.json"), text, "utf-8")
  return text
}

function backlogFiles(dir: string): string[] {
  const base = join(dir, "docs/backlog")
  if (!existsSync(base)) return []
  const out: string[] = []
  const walk = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".md")) out.push(full)
    }
  }
  walk(base)
  return out.sort()
}

function queue(session: TriageSession): TriageResult {
  return { entries: session.entries, dropped: session.dropped, summary: session.summary, duplicates: session.duplicates }
}

describe("backlog tickets stay human-owned", () => {
  test("a confirmed finding becomes one backlog file and the roadmap is untouched", () => {
    const dir = root()
    const before = writeRoadmap(dir)
    const confirmed = finding()
    const session = TriageSession.open({ root: dir, findings: [confirmed], release: "1.27.0" })
    expect(session.entries).toHaveLength(1)
    expect(session.entries[0]!.status).toBe("open")

    const outcome = session.act(confirmed.id, { kind: "create-ticket" })
    expect(outcome.ok).toBe(true)
    const ticket = outcome.ticket!
    expect(ticket.startsWith("docs/backlog/1.27.0/audit-quality-ratchet-as-any-")).toBe(true)

    const text = readFileSync(join(dir, ticket), "utf-8")
    expect(text).toContain("<!-- audit-finding: " + confirmed.id + " -->")
    expect(text).toContain("**Severity:** warning")
    expect(text).toContain("**Confidence:** confirmed")
    expect(text).toContain("**Repro:** bun scripts/quality-ratchet.ts")
    expect(text).toContain("Import into the roadmap is a human decision")

    // The human-owned surfaces are untouched: no import, no working directory.
    expect(existsSync(join(dir, "docs/backlog/working"))).toBe(false)
    expect(readFileSync(join(dir, "docs/roadmap.json"), "utf-8")).toBe(before)
    expect(backlogFiles(dir)).toHaveLength(1)
  })

  test("dedupe never creates a second ticket for the same stable id", () => {
    const dir = root()
    const before = writeRoadmap(dir)
    const one = finding()
    const two = finding({ line: 80, evidence: ["a second observation of the same defect"], symbol: "Foo.bar" })
    expect(two.id).toBe(one.id)

    const session = TriageSession.open({ root: dir, findings: [one, two], release: "1.27.0" })
    expect(session.entries).toHaveLength(1)
    expect(session.duplicates).toBe(1)

    const first = session.act(one.id, { kind: "create-ticket" })
    expect(first.ok).toBe(true)
    const second = session.act(one.id, { kind: "create-ticket" })
    expect(second.ok).toBe(true)
    expect(second.message.startsWith("already ticketed")).toBe(true)
    expect(second.ticket).toBe(first.ticket)
    expect(backlogFiles(dir)).toHaveLength(1)

    // The promote path shares the same index, so a batch re-run adds nothing.
    const promoted = promoteConfirmedFindings({ root: dir, findings: [one, two], version: "1.27.0" })
    expect(promoted.created).toHaveLength(0)
    expect(promoted.skipped).toHaveLength(1)
    expect(backlogFiles(dir)).toHaveLength(1)
    expect(readFileSync(join(dir, "docs/roadmap.json"), "utf-8")).toBe(before)
  })

  test("a ticket records the triage owner, and only confirmed findings get tickets", () => {
    const dir = root()
    const confirmed = finding()
    const session = TriageSession.open({ root: dir, findings: [confirmed], release: "1.27.0" })
    expect(session.act(confirmed.id, { kind: "assign", owner: "platform" }).ok).toBe(true)
    const outcome = session.act(confirmed.id, { kind: "create-ticket" })
    expect(outcome.ok).toBe(true)
    expect(readFileSync(join(dir, outcome.ticket!), "utf-8")).toContain("**Owner:** platform")

    const guess = finding({ confidence: "hypothesis", symbol: "Guess", message: "possible defect" })
    const other = TriageSession.open({ root: dir, findings: [guess], release: "1.27.0" })
    const refused = other.act(guess.id, { kind: "create-ticket" })
    expect(refused.ok).toBe(false)
    expect(refused.message).toContain("never become tickets")
    expect(backlogFiles(dir)).toHaveLength(1)

    expect(other.act(guess.id, { kind: "reject", reason: "not reproducible" }).ok).toBe(true)
    const rejected = other.act(guess.id, { kind: "create-ticket" })
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain("rejected")
  })
})

describe("suppression with expiry", () => {
  test("an active suppression hides the finding and an expired one re-flags it", () => {
    const dir = root()
    const confirmed = finding()
    const june = new Date("2026-06-15T00:00:00.000Z")
    const session = TriageSession.open({ root: dir, findings: [confirmed], now: june })
    const suppressed = session.act(confirmed.id, {
      kind: "suppress",
      owner: "platform",
      reason: "fix is scheduled for the next release",
      expires: "2026-06-30",
    })
    expect(suppressed.ok).toBe(true)
    expect(session.entries[0]!.status).toBe("suppressed")
    expect(session.entries[0]!.owner).toBe("platform")
    expect(session.summary.suppressed).toBe(1)
    expect(existsSync(join(dir, AUDIT_TRIAGE_PATH))).toBe(true)
    expect(backlogFiles(dir)).toHaveLength(0)

    // The expiry day itself is still covered.
    const lastDay = TriageSession.open({ root: dir, findings: [confirmed], now: new Date("2026-06-30T00:00:00.000Z") })
    expect(lastDay.entries[0]!.status).toBe("suppressed")

    // The next day the suppression no longer applies and the finding is back.
    const after = TriageSession.open({ root: dir, findings: [confirmed], now: new Date("2026-07-01T00:00:00.000Z") })
    const entry = after.entries[0]!
    expect(entry.status).toBe("open")
    expect(entry.expiredSuppression?.owner).toBe("platform")
    expect(entry.expiredSuppression?.expires).toBe("2026-06-30")
    expect(after.summary.expired).toBe(1)
    expect(after.summary.suppressed).toBe(0)
    expect(renderTriageScreen(queue(after))).toContain("expired suppression re-flagged")
  })

  test("a suppression without expiry never expires", () => {
    const dir = root()
    const confirmed = finding()
    const session = TriageSession.open({ root: dir, findings: [confirmed], now: new Date("2026-01-01T00:00:00.000Z") })
    expect(session.act(confirmed.id, { kind: "suppress", owner: "platform", reason: "accepted risk" }).ok).toBe(true)
    const later = TriageSession.open({ root: dir, findings: [confirmed], now: new Date("2030-01-01T00:00:00.000Z") })
    expect(later.entries[0]!.status).toBe("suppressed")
    expect(later.entries[0]!.expiredSuppression).toBeUndefined()
  })

  test("suppression requires an owner, a reason and a real date", () => {
    const dir = root()
    const confirmed = finding()
    const session = TriageSession.open({ root: dir, findings: [confirmed] })
    expect(session.act(confirmed.id, { kind: "suppress", owner: "  ", reason: "why" }).message).toContain("owner")
    expect(session.act(confirmed.id, { kind: "suppress", owner: "team", reason: "  " }).message).toContain("reason")
    expect(session.act(confirmed.id, { kind: "suppress", owner: "team", reason: "why", expires: "2026-02-31" }).message).toContain("YYYY-MM-DD")
    expect(session.act(confirmed.id, { kind: "reject", reason: "  " }).message).toContain("reason")
    expect(session.act(confirmed.id, { kind: "assign", owner: " " }).message).toContain("owner")
    expect(session.entries[0]!.status).toBe("open")
    expect(isValidExpiry("2026-02-28")).toBe(true)
    expect(isValidExpiry("2026-2-8")).toBe(false)
  })
})

describe("triage state file", () => {
  test("decisions round-trip through the store and a torn file degrades to empty", () => {
    const dir = root()
    const confirmed = finding()
    const session = TriageSession.open({ root: dir, findings: [confirmed], now: new Date("2026-01-01T00:00:00.000Z") })
    expect(session.act(confirmed.id, { kind: "accept" }).ok).toBe(true)
    const state = parseTriageState(readFileSync(join(dir, AUDIT_TRIAGE_PATH), "utf-8"))
    expect(state.decisions).toHaveLength(1)
    expect(state.decisions[0]!.kind).toBe("accepted")
    const reopened = TriageSession.open({ root: dir, findings: [confirmed] })
    expect(reopened.entries[0]!.status).toBe("accepted")

    writeFileSync(join(dir, AUDIT_TRIAGE_PATH), "not json", "utf-8")
    const torn = TriageSession.open({ root: dir, findings: [confirmed] })
    expect(torn.entries[0]!.status).toBe("open")
    expect(() => parseTriageState("{}")).toThrow()
  })
})

describe("no evidence or repro means no finding", () => {
  test("unproven findings are dropped before they can reach a ticket", () => {
    const dir = root()
    const before = writeRoadmap(dir)
    const noEvidence = { ...finding(), evidence: [] } as AuditFinding
    const noRepro = finding({ repro: "   ", symbol: "NoRepro" })
    const proven = finding({ symbol: "Proven" })
    expect(ineligibleReason(noEvidence)).toBe("no evidence")
    expect(ineligibleReason(noRepro)).toBe("no repro")
    expect(ineligibleReason(proven)).toBeUndefined()

    const result = buildTriage({ findings: [noEvidence, noRepro, proven], today: "2026-01-01" })
    expect(result.entries).toHaveLength(1)
    expect(result.dropped.map((item) => item.reason).sort()).toEqual(["no evidence", "no repro"])
    expect(result.summary.dropped).toBe(2)
    expect(renderTriageScreen(result)).toContain("dropped (2)")

    const session = TriageSession.open({ root: dir, findings: [noEvidence, noRepro, proven], release: "1.27.0" })
    const refused = session.act(noEvidence.id, { kind: "create-ticket" })
    expect(refused.ok).toBe(false)
    expect(refused.message).toContain("unknown finding")
    expect(backlogFiles(dir)).toHaveLength(0)
    expect(readFileSync(join(dir, "docs/roadmap.json"), "utf-8")).toBe(before)
  })
})

describe("triage UI model", () => {
  test("rows, groups and detail expose severity, confidence, owner and status", () => {
    const dir = root()
    const error = finding({ severity: "error", symbol: "Error" })
    const guess = finding({ severity: "warning", confidence: "hypothesis", symbol: "Guess", message: "possible defect" })
    const session = TriageSession.open({ root: dir, findings: [guess, error] })
    const rows = session.rows()
    expect(rows).toHaveLength(2)
    expect(rows[0]!.severity).toBe("error")
    expect(rows[0]!.confidence).toBe("confirmed")
    expect(rows[0]!.owner).toBe("unassigned")
    expect(rows[0]!.status).toBe("open")
    expect(rows[0]!.detail).toContain("packages/opencode/src/foo.ts:10")

    expect(session.act(error.id, { kind: "assign", owner: "platform" }).ok).toBe(true)
    expect(session.act(guess.id, { kind: "accept" }).ok).toBe(true)
    const groups = session.groups()
    expect(groups).toHaveLength(2)
    expect(groups[0]!.owner).toBe("platform")
    expect(groups[groups.length - 1]!.owner).toBe("unassigned")

    const detail = renderTriageDetail(session.entry(error.id)!)
    expect(detail).toContain("owner: platform")
    expect(detail).toContain("evidence:")
    expect(detail).toContain("repro: bun scripts/quality-ratchet.ts")

    const screen = renderTriageScreen(queue(session))
    expect(screen).toContain("platform (1):")
    expect(screen).toContain("[error] [confirmed] open")
    expect(screen).toContain("[warning] [hypothesis] accepted possible defect")
    expect(screen).toContain("unassigned (1):")
  })

  test("accept, reject, suppress and clear persist across sessions", () => {
    const dir = root()
    const confirmed = finding()
    const open = () => TriageSession.open({ root: dir, findings: [confirmed] })

    expect(open().act(confirmed.id, { kind: "accept" }).ok).toBe(true)
    expect(open().entries[0]!.status).toBe("accepted")

    expect(open().act(confirmed.id, { kind: "reject", reason: "will not fix" }).ok).toBe(true)
    expect(open().entries[0]!.status).toBe("rejected")

    expect(open().act(confirmed.id, { kind: "clear" }).ok).toBe(true)
    expect(open().entries[0]!.status).toBe("open")
    expect(open().act(confirmed.id, { kind: "clear" }).ok).toBe(false)

    expect(open().act(confirmed.id, { kind: "suppress", owner: "team", reason: "later" }).ok).toBe(true)
    expect(open().entries[0]!.status).toBe("suppressed")
  })
})

describe("no backlog import", () => {
  test("neither the triage nor the ticket module calls the backlog importer", () => {
    const triage = readFileSync(join(import.meta.dir, "../../../src/nocowboy/audit/triage.ts"), "utf-8")
    const tickets = readFileSync(join(import.meta.dir, "../../../src/nocowboy/audit/tickets.ts"), "utf-8")
    for (const source of [triage, tickets]) {
      expect(source.includes("importBacklog")).toBe(false)
      expect(source.includes("commitBacklogImport")).toBe(false)
      expect(source.includes("BACKLOG_WORKING")).toBe(false)
    }
  })
})

describe("audit sidecar input", () => {
  test("the newest sidecar feeds the queue and a broken one only warns", () => {
    const dir = root()
    mkdirSync(join(dir, "docs/audit"), { recursive: true })
    const older = finding({ symbol: "Older" })
    const newer = finding({ symbol: "Newer" })
    writeFileSync(join(dir, "docs/audit/2026-01-01-audit.json"), JSON.stringify({ confirmed: [older], hypothesis: [] }), "utf-8")
    writeFileSync(join(dir, "docs/audit/2026-02-01-audit.json"), JSON.stringify({ confirmed: [newer], hypothesis: [] }), "utf-8")

    const loaded = latestAuditFindings(dir)
    expect(loaded.path?.endsWith("2026-02-01-audit.json")).toBe(true)
    expect(loaded.findings).toHaveLength(1)
    expect(loaded.findings[0]!.id).toBe(newer.id)

    const session = TriageSession.open({ root: dir })
    expect(session.entries).toHaveLength(1)
    expect(session.source?.endsWith("2026-02-01-audit.json")).toBe(true)

    writeFileSync(join(dir, "docs/audit/2026-03-01-audit.json"), "{", "utf-8")
    const broken = latestAuditFindings(dir)
    expect(broken.findings).toHaveLength(0)
    expect(broken.warning).toContain("could not read")
  })
})
