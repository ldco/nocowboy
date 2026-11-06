/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { AgentProgressView } from "@/nocowboy/agent-teams"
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

const AGENTS: AgentProgressView[] = [
  {
    id: "agent-working",
    label: "busy-worker",
    state: "working",
    idleMs: 2_000,
    source: "tool",
    since: 1,
  },
  {
    id: "agent-stalled",
    label: "stalled-agent",
    state: "stalled",
    idleMs: 12 * 60_000,
    source: "tool",
    detail: "read package.json",
    since: 1,
  },
]

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

test("the problems view groups agents and renders nudge/handoff for a stalled agent", async () => {
  const nudged: string[] = []
  const handed: string[] = []
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <ProblemsView
          agents={AGENTS}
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

    expect(frame).toContain(DEFAULT_PROBLEMS_LABELS.working)
    expect(frame).toContain(DEFAULT_PROBLEMS_LABELS.stalled)
    expect(frame).toContain("busy-worker")
    expect(frame).toContain("stalled-agent")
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

test("an agent that is working has no operator actions", async () => {
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <ProblemsView agents={[AGENTS[0]!]} theme={THEME} labels={DEFAULT_PROBLEMS_LABELS} />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("busy-worker")
    expect(frame).not.toContain(`[${DEFAULT_PROBLEMS_LABELS.nudge}]`)
    expect(frame).not.toContain(`[${DEFAULT_PROBLEMS_LABELS.handoff}]`)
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
