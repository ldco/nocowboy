/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import {
  PROBLEM_STATE_ORDER,
  type AgentProgressView,
  type AgentState,
  type ProblemState,
} from "@/nocowboy/agent-teams"
import {
  DEFAULT_PROBLEMS_LABELS,
  ProblemsView,
  type ProblemsTheme,
} from "@/nocowboy/cli/cmd/tui/routes/session/problems-view"

const THEME: ProblemsTheme = {
  text: "#ffffff",
  textMuted: "#aaaaaa",
  error: "#ff5555",
  warning: "#ffaa00",
  success: "#55ff55",
  info: "#5599ff",
}

const WIDTH = 80
const HEIGHT = 20

function agent(state: AgentState, overrides: Partial<AgentProgressView> = {}): AgentProgressView {
  return {
    id: `agent-${state}`,
    label: `${state}-agent`,
    state,
    idleMs: state === "waiting" ? 0 : 5_000,
    since: 1,
    ...overrides,
  }
}

const WORKING = agent("working", { id: "agent-working", label: "busy-worker", idleMs: 2_000 })
const STALLED = agent("stalled", {
  id: "agent-stalled",
  label: "stalled-agent",
  idleMs: 12 * 60_000,
  source: "tool",
  detail: "read package.json",
})

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

test("a healthy working session renders the empty state, never a row", async () => {
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <ProblemsView agents={[WORKING]} theme={THEME} labels={DEFAULT_PROBLEMS_LABELS} />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain(DEFAULT_PROBLEMS_LABELS.empty)
    expect(frame).not.toContain("busy-worker")
    expect(frame).not.toContain(DEFAULT_PROBLEMS_LABELS.working)
    expect(frame).not.toContain(`[${DEFAULT_PROBLEMS_LABELS.nudge}]`)
    expect(frame).not.toContain(`[${DEFAULT_PROBLEMS_LABELS.handoff}]`)
  } finally {
    app.renderer.destroy()
  }
})

test("mixed working and stalled input renders only the stalled row with its actions", async () => {
  const nudged: string[] = []
  const handed: string[] = []
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <ProblemsView
          agents={[WORKING, STALLED]}
          theme={THEME}
          labels={DEFAULT_PROBLEMS_LABELS}
          onNudge={(id) => nudged.push(id)}
          onHandoff={(id) => handed.push(id)}
        />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()

    expect(frame).toContain(DEFAULT_PROBLEMS_LABELS.stalled)
    expect(frame).toContain("stalled-agent")
    expect(frame).not.toContain("busy-worker")
    expect(frame).not.toContain(DEFAULT_PROBLEMS_LABELS.working)
    expect(frame).not.toContain(DEFAULT_PROBLEMS_LABELS.empty)
    expect(frame).toContain(`[${DEFAULT_PROBLEMS_LABELS.nudge}]`)
    expect(frame).toContain(`[${DEFAULT_PROBLEMS_LABELS.handoff}]`)

    const nudge = locate(frame, `[${DEFAULT_PROBLEMS_LABELS.nudge}]`)
    await app.mockMouse.click(nudge.x, nudge.y)
    expect(nudged).toEqual(["agent-stalled"])

    const handoff = locate(frame, `[${DEFAULT_PROBLEMS_LABELS.handoff}]`)
    await app.mockMouse.click(handoff.x, handoff.y)
    expect(handed).toEqual(["agent-stalled"])
  } finally {
    app.renderer.destroy()
  }
})

test.each(PROBLEM_STATE_ORDER.map((state) => [state] as const))(
  "the %s state renders with nudge and handoff actions",
  async (state: ProblemState) => {
    const target = agent(state, { waitingReason: state === "waiting" ? "permission" : undefined })
    const nudged: string[] = []
    const handed: string[] = []
    const app = await testRender(
      () => (
        <box width={WIDTH} height={HEIGHT} flexDirection="column">
          <ProblemsView
            agents={[WORKING, target]}
            theme={THEME}
            labels={DEFAULT_PROBLEMS_LABELS}
            onNudge={(id) => nudged.push(id)}
            onHandoff={(id) => handed.push(id)}
          />
        </box>
      ),
      { width: WIDTH, height: HEIGHT },
    )

    try {
      await app.renderOnce()
      const frame = app.captureCharFrame()

      expect(frame).toContain(DEFAULT_PROBLEMS_LABELS[state])
      expect(frame).toContain(target.label)
      expect(frame).not.toContain(WORKING.label)
      expect(frame).toContain(`[${DEFAULT_PROBLEMS_LABELS.nudge}]`)
      expect(frame).toContain(`[${DEFAULT_PROBLEMS_LABELS.handoff}]`)

      const nudge = locate(frame, `[${DEFAULT_PROBLEMS_LABELS.nudge}]`)
      await app.mockMouse.click(nudge.x, nudge.y)
      expect(nudged).toEqual([target.id])

      const handoff = locate(frame, `[${DEFAULT_PROBLEMS_LABELS.handoff}]`)
      await app.mockMouse.click(handoff.x, handoff.y)
      expect(handed).toEqual([target.id])
    } finally {
      app.renderer.destroy()
    }
  },
)

test("PROBLEM_STATE_ORDER names only actionable states in urgency order", () => {
  expect(PROBLEM_STATE_ORDER).toEqual(["waiting", "stalled", "loop", "zombie"])
})

test("problem states are grouped in urgency order", async () => {
  const agents = PROBLEM_STATE_ORDER.map((state) => agent(state))
  const app = await testRender(
    () => (
      <box width={WIDTH} height={40} flexDirection="column">
        <ProblemsView agents={agents} theme={THEME} labels={DEFAULT_PROBLEMS_LABELS} />
      </box>
    ),
    { width: WIDTH, height: 40 },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    const rows = (["waiting", "stalled", "loop", "zombie"] as const).map(
      (state) => locate(frame, DEFAULT_PROBLEMS_LABELS[state]).y,
    )
    const sorted = [...rows].sort((a, b) => a - b)
    expect(rows).toEqual(sorted)
    expect(frame).toContain("waiting-agent")
    expect(frame).toContain("stalled-agent")
    expect(frame).toContain("loop-agent")
    expect(frame).toContain("zombie-agent")
  } finally {
    app.renderer.destroy()
  }
})

test("an empty snapshot says there are no problems", async () => {
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <ProblemsView agents={[]} theme={THEME} labels={DEFAULT_PROBLEMS_LABELS} />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain(DEFAULT_PROBLEMS_LABELS.empty)
  } finally {
    app.renderer.destroy()
  }
})
