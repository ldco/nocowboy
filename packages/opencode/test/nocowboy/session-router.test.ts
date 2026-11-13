import { describe, expect, test } from "bun:test"
import {
  classifyHandoffTarget,
  classifyPipelineTransition,
  describeDroppedHandoff,
  finishedRole,
  hubActionAfterHop,
  hubChainAction,
  hubEndedChain,
  isTerminalRoute,
  guardHandoff,
  pipelineDefault,
  routeCandidateLine,
  routeLoop,
  hasRouteAttempt,
  hasRouteDirective,
  isRouteEcho,
  normalizeHandoff,
  parseHandoff,
  parseHandoffAny,
  parseRoute,
  renderHandoff,
  renderRoutedTask,
  routeToHandoff,
  routedTurnRan,
  settleHop,
  stripRouteDirective,
} from "@/session/router"

const handoff = {
  target: "worker",
  reason: "design is done",
  context: "implement the widget in src/widget.ts",
  artifacts: ["docs/design.md"],
}

describe("structured Handoff", () => {
  test("parses a fenced handoff block", () => {
    const text = `prose\n\`\`\`handoff\n${JSON.stringify(handoff)}\n\`\`\`\ntrailing`
    expect(parseHandoff(text)).toEqual(handoff)
  })

  test("parses an inline #handoff JSON", () => {
    expect(parseHandoff(`#handoff: ${JSON.stringify(handoff)}`)).toEqual(handoff)
  })

  test("returns null on malformed JSON, missing target, or absence", () => {
    expect(parseHandoff("```handoff\n{not json}\n```")).toBeNull()
    expect(parseHandoff('```handoff\n{"reason":"x"}\n```')).toBeNull()
    expect(parseHandoff("no handoff here")).toBeNull()
  })

  test("normalizeHandoff defaults reason/context and filters non-string artifacts", () => {
    expect(normalizeHandoff({ target: " worker ", artifacts: ["a.md", 7, "", "b.md"] })).toEqual({
      target: "worker",
      reason: "",
      context: "",
      artifacts: ["a.md", "b.md"],
    })
    expect(normalizeHandoff({})).toBeNull()
    expect(normalizeHandoff("nope")).toBeNull()
  })

  test("renderHandoff round-trips through parseHandoff", () => {
    expect(parseHandoff(renderHandoff(handoff))).toEqual(handoff)
  })
})

describe("legacy #route: as a compatibility adapter", () => {
  const text = "#route: reviewer check the diff\nLook for regressions."

  test("the legacy parser still works", () => {
    expect(hasRouteDirective(text)).toBe(true)
    expect(parseRoute(text)).toEqual({
      agent: "reviewer",
      description: "check the diff",
      prompt: "Look for regressions.",
    })
  })

  test("routeToHandoff maps the directive onto the typed Handoff", () => {
    expect(routeToHandoff(parseRoute(text)!)).toEqual({
      target: "reviewer",
      reason: "check the diff",
      context: "Look for regressions.",
      artifacts: [],
    })
  })

  test("stripRouteDirective removes the legacy directive", () => {
    expect(stripRouteDirective(text)).toBe("Look for regressions.")
  })
})

describe("legacy #route: styled as markdown is still a directive", () => {
  // A reviewer ended its verdict with `` `#route: auto ...` `` and the literal
  // backtick defeated the parser: the session stayed on the reviewer and never
  // returned to auto (2026-11-12). The same happens with bold emphasis.
  test("parses inline-code, bold and verdict-prefixed directives", () => {
    for (const text of ["`#route: worker do it`", "**#route: worker do it**", "_#route: worker do it_"]) {
      expect(hasRouteDirective(text)).toBe(true)
      expect(parseRoute(text)).toEqual({ agent: "worker", description: "do it", prompt: "do it" })
    }
    const verdict = "✅ APPROVED\n\n`#route: auto reason`"
    expect(parseRoute(verdict)).toEqual({ agent: "auto", description: "reason", prompt: "reason" })
  })

  test("keeps the body after a wrapped directive", () => {
    const text = "`#route: reviewer check the diff`\nLook for regressions."
    expect(parseRoute(text)).toEqual({
      agent: "reviewer",
      description: "check the diff",
      prompt: "Look for regressions.",
    })
  })

  test("a directive shown in a fenced block is an example, not a handoff", () => {
    const text = "prose\n\n```bash\n#route: worker example\n```\ntail"
    expect(hasRouteDirective(text)).toBe(false)
    expect(parseRoute(text)).toBeNull()
    // A fenced example is context and survives the strip; the real line does not.
    expect(stripRouteDirective(text)).toBe(text)
    expect(stripRouteDirective("`#route: auto reason`\nbody")).toBe("body")
  })

  test("tracks fence length and tilde fences", () => {
    expect(parseRoute("````\n#route: worker x\n````")).toBeNull()
    expect(parseRoute("~~~\n#route: worker x\n~~~")).toBeNull()
  })
})

describe("legacy #route: inline-code directive followed by prose", () => {
  // Producers write `` `#route: worker` — reason `` far more often than a fully
  // wrapped line. The symmetric unwrapper never matched it and the chain stopped
  // (2026-11-12, third occurrence in one session).
  test("parses the directive and keeps the explanation as description", () => {
    expect(parseRoute("`#route: worker` — создать 4 файла тикетов")).toEqual({
      agent: "worker",
      description: "создать 4 файла тикетов",
      prompt: "создать 4 файла тикетов",
    })
    expect(parseRoute("**#route: auto** — reason")).toEqual({
      agent: "auto",
      description: "reason",
      prompt: "reason",
    })
    expect(parseRoute("`#route: reviewer` — check the diff\nLook for regressions.")).toEqual({
      agent: "reviewer",
      description: "check the diff",
      prompt: "Look for regressions.",
    })
  })

  test("an inline directive is a control line, a fenced example is not", () => {
    expect(stripRouteDirective("`#route: auto` — reason\nbody")).toBe("body")
    const fenced = "```\n`#route: worker` — example\n```"
    expect(parseRoute(fenced)).toBeNull()
    expect(stripRouteDirective(fenced)).toBe(fenced)
    expect(parseRoute("см. `#route: worker` в промпте")).toBeNull()
  })
})

describe("routeCandidateLine — the raw directive line, for the loud stop", () => {
  test("reports the first directive line outside a fence", () => {
    expect(routeCandidateLine("body\n`#route: worker` — do it")).toBe("`#route: worker` — do it")
    expect(routeCandidateLine("```\n#route: worker example\n```")).toBeUndefined()
    expect(routeCandidateLine("no directive")).toBeUndefined()
  })

  test("truncates a long line instead of dumping the message", () => {
    const long = `#route: worker ${"x".repeat(300)}`
    const line = routeCandidateLine(long)
    expect(line?.length).toBeLessThanOrEqual(160)
    expect(line?.endsWith("...")).toBe(true)
  })
})

describe("stage routing — the next role is derived from the stage", () => {
  // ADR-022: the pipeline no longer routes through auto between stages. A
  // forgotten directive advances to the default, and the default always lands
  // in a spec or a verifier — never in a worker starting fresh work.
  test("each pipeline role defaults to the next stage", () => {
    expect(pipelineDefault("architect")).toBe("planner")
    expect(pipelineDefault("planner")).toBe("worker")
    expect(pipelineDefault("worker")).toBe("reviewer")
    expect(pipelineDefault("reviewer")).toBe("auto")
  })

  test("a role outside the pipeline has no default", () => {
    expect(pipelineDefault("nocowboy")).toBeUndefined()
    expect(pipelineDefault("auto")).toBeUndefined()
    expect(pipelineDefault(undefined)).toBeUndefined()
  })

  test("legal overrides are declared per stage", () => {
    expect(classifyPipelineTransition({ from: "worker", to: "reviewer" })).toBe("hop")
    expect(classifyPipelineTransition({ from: "worker", to: "architect" })).toBe("hop")
    expect(classifyPipelineTransition({ from: "worker", to: "auto" })).toBe("hop")
    expect(classifyPipelineTransition({ from: "reviewer", to: "worker" })).toBe("hop")
    expect(classifyPipelineTransition({ from: "reviewer", to: "planner" })).toBe("illegal")
    expect(classifyPipelineTransition({ from: "architect", to: "worker" })).toBe("hop")
    expect(classifyPipelineTransition({ from: "planner", to: "architect" })).toBe("hop")
  })

  test("a non-pipeline role keeps the legacy freedom", () => {
    expect(classifyPipelineTransition({ from: "nocowboy", to: "worker" })).toBe("hop")
  })
})

describe("routeLoop — the bound the hub used to be", () => {
  test("a healthy pipeline chain is not a loop", () => {
    expect(routeLoop(["architect->planner", "planner->worker", "worker->reviewer", "reviewer->auto"])).toBe(false)
  })

  test("a two-role ping-pong is a loop", () => {
    const chain = ["worker->reviewer", "reviewer->worker", "worker->reviewer"]
    expect(routeLoop(chain)).toBe(false)
    expect(routeLoop([...chain, "reviewer->worker"])).toBe(true)
  })

  test("the same ordered pair three times in a row is a loop", () => {
    expect(routeLoop(["worker->reviewer", "worker->reviewer", "worker->reviewer"])).toBe(true)
  })
})

describe("stripRouteDirective — the directive is a control line, not content", () => {
  test("removes every directive line and keeps the body", () => {
    const text = "#route: worker: implement it\nBody line.\n#route: reviewer check it"
    expect(stripRouteDirective(text)).toBe("Body line.")
  })

  test("removes a fenced handoff block and an inline #handoff line", () => {
    const fenced = `prose\n\`\`\`handoff\n${JSON.stringify(handoff)}\n\`\`\`\ntrailing`
    expect(stripRouteDirective(fenced)).toBe("prose\n\ntrailing")
    expect(stripRouteDirective(`prose\n#handoff: ${JSON.stringify(handoff)}`)).toBe("prose")
  })
})

describe("isRouteEcho — an echo is not work", () => {
  const source = "#route: worker implement it\nWrite the fd probe test."

  test("a verbatim copy of the handoff is an echo", () => {
    expect(isRouteEcho(source, source)).toBe(true)
  })

  test("a copy without the directive line is still an echo", () => {
    expect(isRouteEcho("Write the fd probe test.", source)).toBe(true)
  })

  test("different output is not an echo", () => {
    expect(isRouteEcho("Implemented the probe; tests pass.", source)).toBe(false)
  })

  test("the same body handed to a DIFFERENT agent is not an echo", () => {
    expect(isRouteEcho("#route: reviewer do it\nWrite the test.", "#route: worker do it\nWrite the test.")).toBe(false)
  })

  test("a body-less directive is an echo only when identical", () => {
    expect(isRouteEcho("#route: worker", "#route: worker")).toBe(true)
    expect(isRouteEcho("#route: planner", "#route: worker")).toBe(false)
  })
})

describe("renderRoutedTask — the assignment is a user turn, not a system block", () => {
  test("carries the task and closes the tag", () => {
    const text = renderRoutedTask("Write the fd probe test.")
    expect(text.startsWith("<routed_task>")).toBe(true)
    expect(text).toContain("Write the fd probe test.")
    expect(text.trimEnd().endsWith("</routed_task>")).toBe(true)
  })

  test("forbids restating the handoff and self-routing", () => {
    const text = renderRoutedTask("Write the fd probe test.")
    expect(text).toContain("Do not restate")
    expect(text).toContain("routing to yourself ends the chain")
  })
})

describe("guardHandoff — identity first, text second", () => {
  const source = "#route: worker implement it\nWrite the fd probe test."

  test("a fresh message with new text may hop", () => {
    expect(guardHandoff({ messageID: "msg_2", text: "did the work", consumedMessageID: "msg_1" })).toBe("new")
  })

  test("the consumed message is never parsed a second time", () => {
    expect(
      guardHandoff({ messageID: "msg_1", text: source, consumedMessageID: "msg_1", handedText: source }),
    ).toBe("consumed")
  })

  test("an older message is never consumed again", () => {
    expect(
      guardHandoff({ messageID: "msg_01", text: source, consumedMessageID: "msg_02", handedText: source }),
    ).toBe("consumed")
  })

  test("a newer message that repeats the handoff is an echo", () => {
    expect(
      guardHandoff({ messageID: "msg_2", text: source, consumedMessageID: "msg_1", handedText: source }),
    ).toBe("echo")
  })

  test("without chain state every message is fresh", () => {
    expect(guardHandoff({ messageID: "msg_1", text: source })).toBe("new")
  })
})

describe("routedTurnRan — a cosmetic switch is not a hop", () => {
  const base = {
    sourceMessageID: "msg_1",
    targetAgent: "worker",
    messageID: "msg_2",
    role: "assistant",
    agent: "worker",
    parts: 1,
  }

  test("a new message under the target counts", () => {
    expect(routedTurnRan(base)).toBe(true)
  })

  test("the previous message does not", () => {
    expect(routedTurnRan({ ...base, messageID: "msg_1" })).toBe(false)
  })

  test("a message under another agent does not", () => {
    expect(routedTurnRan({ ...base, agent: "auto" })).toBe(false)
  })

  test("an empty message does not", () => {
    expect(routedTurnRan({ ...base, parts: 0 })).toBe(false)
  })
})

describe("parseHandoffAny — one entry point for the session loop", () => {
  test("prefers the structured handoff", () => {
    const text = `\`\`\`handoff\n${JSON.stringify(handoff)}\n\`\`\`\n#route: reviewer other`
    expect(parseHandoffAny(text)).toEqual(handoff)
  })

  test("falls back to the legacy #route adapter", () => {
    expect(parseHandoffAny("#route: planner plan it")?.target).toBe("planner")
  })

  test("returns null when neither is present", () => {
    expect(parseHandoffAny("just a normal answer")).toBeNull()
  })
})

describe("classifyHandoffTarget — a dropped handoff is never silent", () => {
  test("a different user-facing agent is a hop", () => {
    expect(
      classifyHandoffTarget({
        target: "worker",
        currentAgent: "architect",
        resolved: { name: "worker" },
      }),
    ).toEqual({ action: "hop", agent: "worker" })
  })

  test("routing to the agent that just finished is a self drop", () => {
    expect(
      classifyHandoffTarget({
        target: "architect",
        currentAgent: "architect",
        resolved: { name: "architect" },
      }),
    ).toEqual({ action: "drop", reason: "self" })
  })

  test("a subagent target is dropped", () => {
    expect(
      classifyHandoffTarget({
        target: "scout",
        currentAgent: "worker",
        resolved: { name: "scout", mode: "subagent" },
      }),
    ).toEqual({ action: "drop", reason: "subagent" })
  })

  test("a hidden internal agent is dropped", () => {
    expect(
      classifyHandoffTarget({
        target: "title",
        currentAgent: "worker",
        resolved: { name: "title", hidden: true },
      }),
    ).toEqual({ action: "drop", reason: "hidden" })
  })

  test("an unresolved target is an unknown drop", () => {
    expect(
      classifyHandoffTarget({ target: "nobody", currentAgent: "worker", resolved: undefined }),
    ).toEqual({ action: "drop", reason: "unknown" })
  })

  test("without a current agent only self is impossible — a real target hops", () => {
    expect(
      classifyHandoffTarget({ target: "worker", currentAgent: undefined, resolved: { name: "worker" } }),
    ).toEqual({ action: "hop", agent: "worker" })
  })
})

describe("describeDroppedHandoff — the toast text explains why", () => {
  test("a self drop names the current agent and the valid roles", () => {
    const toast = describeDroppedHandoff({ reason: "self", currentAgent: "architect", target: "architect" })
    expect(toast.title).toBe("Handoff ignored")
    expect(toast.message).toContain("architect")
    for (const role of ["planner", "worker", "reviewer", "auto"]) {
      expect(toast.message).toContain(role)
    }
  })

  test("the hop limit is reported distinctly", () => {
    const toast = describeDroppedHandoff({ reason: "hop-limit", currentAgent: "worker", target: "reviewer" })
    expect(toast.message).toContain("8 hops")
  })

  test("a cancelled hop says the task was not executed", () => {
    const toast = describeDroppedHandoff({ reason: "cancelled", currentAgent: "auto", target: "worker" })
    expect(toast.title).toBe("Handoff cancelled")
    expect(toast.message).toContain("worker")
    expect(toast.message).toContain("not executed")
  })

  test("a routed agent that ended on prose stops the chain visibly", () => {
    const toast = describeDroppedHandoff({ reason: "no-directive", currentAgent: "worker", target: "" })
    expect(toast.title).toBe("Handoff stopped")
    expect(toast.message).toContain("worker")
    expect(toast.message).toContain("without a #route")
    expect(toast.message).toContain("continue")
  })

  test("a preempted hop says it is re-queued", () => {
    const toast = describeDroppedHandoff({ reason: "preempted", currentAgent: "auto", target: "worker" })
    expect(toast.title).toBe("Handoff interrupted")
    expect(toast.message).toContain("worker")
    expect(toast.message).toContain("Re-queuing")
  })
})

describe("settleHop — an empty hop is retried unless the user aborted", () => {
  test("a hop that produced work ran", () => {
    expect(settleHop({ produced: true, cancelled: false, retried: false })).toEqual({ action: "ran" })
    expect(settleHop({ produced: true, cancelled: true, retried: true })).toEqual({ action: "ran" })
  })

  test("an empty hop with an unchanged queue was preempted and is retried", () => {
    expect(settleHop({ produced: false, cancelled: false, retried: false })).toEqual({ action: "retry" })
  })

  test("an empty hop after a user abort stops as cancelled — never re-run", () => {
    expect(settleHop({ produced: false, cancelled: true, retried: false })).toEqual({
      action: "stop",
      reason: "cancelled",
    })
    expect(settleHop({ produced: false, cancelled: true, retried: true })).toEqual({
      action: "stop",
      reason: "cancelled",
    })
  })

  test("a retried hop that is still empty stops as no-work", () => {
    expect(settleHop({ produced: false, cancelled: false, retried: true })).toEqual({
      action: "stop",
      reason: "no-work",
    })
  })
})

describe("renderRoutedTask — not a directive", () => {
  // A routed task is delivered as a model-only user message and is never
  // persisted; it must also never parse back as a new handoff, or a restarted
  // turn could consume it a second time (the 2026-11-10 replay).
  test("the rendered task is not a handoff directive", () => {
    const rendered = renderRoutedTask("close both defects: fix A and B")
    expect(parseHandoffAny(rendered)).toBeNull()
    expect(hasRouteDirective(rendered)).toBe(false)
  })

  test("it instructs a tool call and forbids self-routing", () => {
    const rendered = renderRoutedTask("do the work")
    expect(rendered).toContain("Start with a tool call")
    expect(rendered).toContain("Do not emit a `#route:` line")
    expect(rendered).toContain("do the work")
  })
})

describe("hubEndedChain — a finished hub turn is a clean end, not a stop", () => {
  test("the hub ending on prose completes the chain", () => {
    expect(hubEndedChain({ role: "auto", wroteRoute: false })).toBe(true)
  })

  test("a role that is not the hub keeps the loud stop", () => {
    expect(hubEndedChain({ role: "worker", wroteRoute: false })).toBe(false)
    expect(hubEndedChain({ role: "reviewer", wroteRoute: false })).toBe(false)
  })

  test("a route the hub wrote but that failed to parse is still a stop", () => {
    // Otherwise a malformed directive would be reported as a successful run.
    expect(hubEndedChain({ role: "auto", wroteRoute: true })).toBe(false)
  })
})

describe("finishedRole — the last hop's target outranks the message the scan found", () => {
  test("a hop into auto is the hub even when the directive scan resolved an older role", () => {
    // 2026-11-13: reviewer→auto, the closing auto prose carried no directive,
    // so `handoffSourceOf` returned the reviewer's message. Reading that message's
    // agent made `hubEndedChain` return false and the chain stopped as
    // `no-directive` instead of nudging the hub.
    const role = finishedRole({ routedAgent: "auto", messageAgent: "reviewer" })
    expect(role).toBe("auto")
    expect(hubEndedChain({ role, wroteRoute: false })).toBe(true)
  })

  test("without a recorded hop the message agent is the fallback", () => {
    expect(finishedRole({ messageAgent: "worker" })).toBe("worker")
    expect(finishedRole({ current: "auto" })).toBe("auto")
  })

  test("a chain whose last hop went to worker does not become the hub", () => {
    const role = finishedRole({ routedAgent: "worker", messageAgent: "reviewer" })
    expect(role).toBe("worker")
    expect(hubEndedChain({ role, wroteRoute: false })).toBe(false)
  })
})

describe("hubActionAfterHop — a hopped chain never ends silently on prose", () => {
  test("reviewer→auto ending on prose without a directive gets the nudge", () => {
    // The production failure (2026-11-13): hop=3 went to auto, auto closed on
    // prose, the directive scan resolved the reviewer's older message, so
    // `hubEndedChain` saw "not the hub" and the chain ended `no-directive`.
    expect(hubActionAfterHop({ hop: 3, nudged: false, wroteRoute: false, spoke: true, hubEnded: false })).toBe("nudge")
  })

  test("an unparsable route stays a loud stop instead of a nudge", () => {
    expect(hubActionAfterHop({ hop: 2, nudged: false, wroteRoute: true, spoke: true, hubEnded: false })).toBe("stop")
  })

  test("one nudge per prompt turn, then the hub's answer stands", () => {
    expect(hubActionAfterHop({ hop: 3, nudged: true, wroteRoute: false, spoke: true, hubEnded: true })).toBe("skip")
  })

  test("a textless turn is a dead provider, not a forgotten route", () => {
    expect(hubActionAfterHop({ hop: 2, nudged: false, wroteRoute: false, spoke: false, hubEnded: false })).toBe("stop")
  })

  test("a chain that never hopped keeps ordinary chat behaviour", () => {
    expect(hubActionAfterHop({ hop: 0, nudged: false, wroteRoute: false, spoke: true, hubEnded: true })).toBe("skip")
  })

  test("the hub's own prose after a nudge is a completed run, not a stop", () => {
    expect(hubActionAfterHop({ hop: 4, nudged: true, wroteRoute: false, spoke: true, hubEnded: true })).toBe("skip")
  })
})

describe("describeDroppedHandoff — every exit says what actually happened", () => {
  test("a deliberate hub completion is reported as a completed run", () => {
    expect(describeDroppedHandoff({ reason: "completed", currentAgent: "auto", target: "" })).toEqual({
      title: "Run complete",
      message: "The hub finished the chain — no further role was routed.",
      variant: "success",
    })
  })

  test("a role that ended without a directive still reports the stop", () => {
    const notice = describeDroppedHandoff({ reason: "no-directive", currentAgent: "worker", target: "" })
    expect(notice.title).toBe("Handoff stopped")
    expect(notice.message).toContain("worker")
    expect(notice.message).toContain("reply \"continue\"")
  })
})

describe("describeDroppedHandoff — the colour matches the outcome", () => {
  test("a completed run is green, a broken handoff is red, an interruption is yellow", () => {
    expect(describeDroppedHandoff({ reason: "completed", currentAgent: "auto", target: "" }).variant).toBe("success")
    expect(describeDroppedHandoff({ reason: "no-directive", currentAgent: "worker", target: "" }).variant).toBe("error")
    expect(describeDroppedHandoff({ reason: "echo", currentAgent: "worker", target: "reviewer" }).variant).toBe("error")
    expect(describeDroppedHandoff({ reason: "self", currentAgent: "auto", target: "auto" }).variant).toBe("error")
    expect(describeDroppedHandoff({ reason: "cancelled", currentAgent: "auto", target: "worker" }).variant).toBe("warning")
    expect(describeDroppedHandoff({ reason: "preempted", currentAgent: "auto", target: "worker" }).variant).toBe("warning")
  })
})

describe("hasRouteAttempt — a written route is not the same as a valid one", () => {
  test("a bare #route: counts as an attempt even though it cannot parse", () => {
    // Without this, a hub that wrote `#route:` with no target was reported as
    // "Run complete" — a broken directive presented as success.
    expect(hasRouteAttempt("#route:")).toBe(true)
    expect(hasRouteDirective("#route:")).toBe(false)
  })

  test("a valid route is an attempt too", () => {
    expect(hasRouteAttempt("#route: worker do it")).toBe(true)
  })

  test("prose and fenced examples are not attempts", () => {
    expect(hasRouteAttempt("just a report, no directive")).toBe(false)
    expect(hasRouteAttempt("```\n#route: worker example\n```")).toBe(false)
  })
})

describe("isTerminalRoute — #route: none closes the chain on purpose", () => {
  test("none in any casing is terminal", () => {
    expect(isTerminalRoute("none")).toBe(true)
    expect(isTerminalRoute("NONE")).toBe(true)
    expect(isTerminalRoute("  None ")).toBe(true)
  })

  test("a real role or no target is not terminal", () => {
    expect(isTerminalRoute("worker")).toBe(false)
    expect(isTerminalRoute("")).toBe(false)
    expect(isTerminalRoute(undefined)).toBe(false)
  })
})

describe("hubChainAction — one bounded nudge, then the hub's final prose", () => {
  test("the hub closing a chain that never hopped needs no nudge", () => {
    expect(hubChainAction({ hubEnded: true, hop: 0, nudged: false })).toBe("skip")
  })

  test("a forgetful hub is nudged exactly once", () => {
    expect(hubChainAction({ hubEnded: true, hop: 2, nudged: false })).toBe("nudge")
  })

  test("a hub that ends on prose after the nudge completed the run", () => {
    // The hub is the only router; after one reminder its prose is its final
    // answer. A completed run must not be reported as a broken handoff.
    expect(hubChainAction({ hubEnded: true, hop: 3, nudged: true })).toBe("skip")
  })

  test("a role that is not the hub always stops", () => {
    expect(hubChainAction({ hubEnded: false, hop: 2, nudged: false })).toBe("stop")
    expect(hubChainAction({ hubEnded: false, hop: 2, nudged: true })).toBe("stop")
  })
})
