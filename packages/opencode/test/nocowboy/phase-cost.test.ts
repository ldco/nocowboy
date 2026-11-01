import { describe, expect, it } from "bun:test"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { MessageV2 } from "../../src/session/message-v2"
import { ModelID, ProviderID } from "../../src/provider/schema"
import type { PhaseTokens } from "../../src/nocowboy/phase-cost"
import { PhaseCostCollector, addTokens, emptyTokens, sumStepTokens } from "../../src/nocowboy/phase-cost"

const ref = { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model") }

type StepTokens = MessageV2.StepFinishPart["tokens"]

function stepTokens(input: number, output: number, reasoning: number, cacheRead = 0, cacheWrite = 0): StepTokens {
  return { total: input + output + reasoning + cacheRead + cacheWrite, input, output, reasoning, cache: { read: cacheRead, write: cacheWrite } }
}

function stepPart(sessionID: SessionID, messageID: MessageID, t: StepTokens): MessageV2.StepFinishPart {
  return { id: PartID.ascending(), sessionID, messageID, type: "step-finish", reason: "stop", cost: 0, tokens: t }
}

function assistant(sessionID: SessionID, t: StepTokens): MessageV2.WithParts {
  const messageID = MessageID.ascending()
  const info: MessageV2.Assistant = {
    id: messageID,
    sessionID,
    role: "assistant",
    time: { created: Date.now() },
    parentID: MessageID.ascending(),
    modelID: ref.modelID,
    providerID: ref.providerID,
    mode: "build",
    agent: "worker",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: stepTokens(0, 0, 0),
  }
  return { info, parts: [stepPart(sessionID, messageID, t)] }
}

const flat = (input: number, output: number, reasoning: number, cacheRead = 0, cacheWrite = 0): PhaseTokens => ({
  input,
  output,
  reasoning,
  cacheRead,
  cacheWrite,
})

describe("sumStepTokens", () => {
  it("sums input/output/reasoning/cache across assistant messages", () => {
    const sessionID = SessionID.descending()
    const msgs = [assistant(sessionID, stepTokens(10, 5, 3, 1, 2)), assistant(sessionID, stepTokens(100, 50, 30, 10, 20))]
    expect(sumStepTokens(msgs)).toEqual(flat(110, 55, 33, 11, 22))
  })

  it("ignores parts that are not step-finish", () => {
    const sessionID = SessionID.descending()
    const messageID = MessageID.ascending()
    const info: MessageV2.Assistant = {
      id: messageID,
      sessionID,
      role: "assistant",
      time: { created: Date.now() },
      parentID: MessageID.ascending(),
      modelID: ref.modelID,
      providerID: ref.providerID,
      mode: "build",
      agent: "worker",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: stepTokens(0, 0, 0),
    }
    const msg: MessageV2.WithParts = { info, parts: [{ id: PartID.ascending(), sessionID, messageID, type: "text", text: "hello", time: { start: 0, end: 0 }, synthetic: false }] }
    expect(sumStepTokens([msg])).toEqual(emptyTokens())
  })
})

describe("PhaseCostCollector", () => {
  it("accumulates per-phase and per-item, snapshot always has all four phases", () => {
    const c = new PhaseCostCollector()
    c.record({ phase: "worker", tokens: flat(100, 50, 20), calls: 1, wallMs: 5000, item: "a" })
    c.record({ phase: "worker", tokens: flat(10, 5, 2), calls: 1, wallMs: 1000, item: "a" })
    c.record({ phase: "reviewer", tokens: flat(30, 15, 40), calls: 1, wallMs: 3000, item: "a" })
    c.record({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: 120000 })

    const snap = c.snapshot()
    expect(snap.phases.worker.tokens).toEqual(flat(110, 55, 22))
    expect(snap.phases.worker.calls).toBe(2)
    expect(snap.phases.worker.wallMs).toBe(6000)
    expect(snap.phases.reviewer.tokens.reasoning).toBe(40)
    expect(snap.phases.audit.tokens).toEqual(emptyTokens())
    expect(snap.phases.audit.wallMs).toBe(120000)
    expect(snap.phases.conductor).toEqual({ tokens: emptyTokens(), calls: 0, wallMs: 0 })
    expect(snap.items).toHaveLength(1)
    expect(snap.items[0]!.id).toBe("a")
    expect(snap.items[0]!.metrics.tokens.input).toBe(140)
  })

  it("reset clears both maps", () => {
    const c = new PhaseCostCollector()
    c.record({ phase: "worker", tokens: flat(1, 1, 1) })
    c.reset()
    expect(c.snapshot().items).toHaveLength(0)
    expect(c.snapshot().phases.worker.tokens).toEqual(emptyTokens())
  })
})

describe("addTokens", () => {
  it("adds field-wise", () => {
    expect(addTokens(flat(1, 2, 3, 4, 5), flat(10, 20, 30, 40, 50))).toEqual(flat(11, 22, 33, 44, 55))
  })
})