import { afterEach, describe, expect, test } from "bun:test"
import { createApiClient } from "../src/api/client"
import { ControlPlane, type WakeOptions } from "../src/state/control-plane"
import type { Part, PermissionRequest, QuestionRequest, SessionInfo, SessionStatusMap, WithParts } from "../src/api/types"

const WORKTREE = "/tmp/nocowboy-demo"
const DIRECTORY_HEADER = "x-nocowboy-directory"

type Received = {
  method: string
  path: string
  headers: Record<string, string>
  body?: unknown
}

type Scenario = {
  messagesText: string
  extraParts?: Part[]
  sessions?: SessionInfo[]
  statuses?: SessionStatusMap
  permissions?: PermissionRequest[]
  questions?: QuestionRequest[]
}

function assistantInfo(cost = 0.42) {
  return {
    id: "msg_assistant",
    sessionID: "ses_1",
    role: "assistant" as const,
    providerID: "anthropic",
    modelID: "claude-sonnet-4",
    cost,
  }
}

function textPart(text: string): Part {
  return {
    id: "prt_text",
    sessionID: "ses_1",
    messageID: "msg_assistant",
    type: "text",
    text,
  }
}

function toolPart(): Part {
  return {
    id: "prt_tool",
    sessionID: "ses_1",
    messageID: "msg_assistant",
    type: "tool",
    tool: "bash",
    callID: "call_1",
    state: {
      status: "completed",
      input: { command: "ls" },
      output: "README.md",
      title: "List files",
      metadata: {},
      time: { start: 1, end: 2 },
    },
  }
}

function patchPart(): Part {
  return {
    id: "prt_patch",
    sessionID: "ses_1",
    messageID: "msg_assistant",
    type: "patch",
    hash: "abc123",
    files: ["src/parser.ts", "src/parser.test.ts"],
  }
}

function messages(text: string, extraParts: Part[] = []): WithParts[] {
  return [{ info: assistantInfo(), parts: [textPart(text), ...extraParts] }]
}

function defaultSessions(): SessionInfo[] {
  return [
    {
      id: "ses_1",
      slug: "fix-the-parser",
      projectID: "prj_1",
      directory: WORKTREE,
      title: "Fix the parser",
      cost: 0.42,
      model: { id: "claude-sonnet-4", providerID: "anthropic" },
      time: { created: 1_000, updated: 2_000 },
    },
  ]
}

function defaultPermissions(): PermissionRequest[] {
  return [
    {
      id: "per_1",
      sessionID: "ses_1",
      permission: "bash",
      patterns: ["ls"],
      metadata: { command: "ls" },
      always: ["bash *"],
    },
    {
      id: "per_2",
      sessionID: "ses_1",
      permission: "edit",
      patterns: ["src/parser.ts"],
      metadata: {},
      always: [],
    },
  ]
}

function defaultQuestions(): QuestionRequest[] {
  return [
    {
      id: "que_1",
      sessionID: "ses_1",
      questions: [
        {
          question: "Which parser should I keep?",
          header: "Parser",
          options: [
            { label: "Recursive descent", description: "Keep the current parser" },
            { label: "Pratt", description: "Rewrite with precedence climbing" },
          ],
        },
      ],
    },
  ]
}

function createHarness(
  scenario: Scenario,
  options: { wake?: WakeOptions; now?: () => number } = {},
) {
  const requests: Received[] = []
  const controllers = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()
  let messageReads = 0
  let streamConnections = 0
  let eventID = 0

  let sessions = scenario.sessions ?? defaultSessions()
  let statuses: SessionStatusMap = scenario.statuses ?? { ses_1: { type: "busy" } }
  let permissions = scenario.permissions ?? defaultPermissions()
  let questions = scenario.questions ?? defaultQuestions()
  let serverText = scenario.messagesText
  const extraParts = scenario.extraParts ?? []

  function json(value: unknown): Response {
    return Response.json(value)
  }

  function frame(event: { id?: string; type: string; properties: unknown }) {
    const payload = JSON.stringify({ id: event.id ?? `evt_${++eventID}`, type: event.type, properties: event.properties })
    return `data: ${payload}\n\n`
  }

  function send(event: { id?: string; type: string; properties: unknown }) {
    const chunk = encoder.encode(frame(event))
    for (const controller of controllers) {
      try {
        controller.enqueue(chunk)
      } catch {
        controllers.delete(controller)
      }
    }
    return event
  }

  function dropStreams() {
    for (const controller of controllers) {
      try {
        controller.close()
      } catch {
        // already closed
      }
    }
    controllers.clear()
  }

  async function handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const rawBody = request.method === "POST" ? await request.text() : ""
    requests.push({
      method: request.method,
      path: url.pathname,
      headers: Object.fromEntries(request.headers.entries()),
      body: rawBody ? JSON.parse(rawBody) : undefined,
    })

    if (request.method === "GET" && url.pathname === "/project") {
      return json([
        {
          id: "prj_1",
          worktree: WORKTREE,
          name: "NoCowboy demo",
          time: { created: 1, updated: 2 },
          sandboxes: [],
        },
        {
          id: "prj_2",
          worktree: "/tmp/nocowboy-other",
          name: "Second workspace",
          time: { created: 1, updated: 2 },
          sandboxes: [],
        },
      ])
    }

    if (request.method === "GET" && url.pathname === "/session") return json(sessions)
    if (request.method === "GET" && url.pathname === "/session/status") return json(statuses)
    if (request.method === "GET" && url.pathname === "/permission") return json(permissions)
    if (request.method === "GET" && url.pathname === "/question") return json(questions)

    if (request.method === "GET" && url.pathname === "/session/ses_1/message") {
      messageReads++
      return json(messages(serverText, extraParts))
    }

    if (request.method === "POST" && url.pathname === "/permission/per_1/reply") {
      permissions = permissions.filter((item) => item.id !== "per_1")
      return json(true)
    }
    if (request.method === "POST" && url.pathname === "/permission/per_2/reply") {
      permissions = permissions.filter((item) => item.id !== "per_2")
      return json(true)
    }
    if (request.method === "POST" && url.pathname === "/question/que_1/reply") {
      questions = questions.filter((item) => item.id !== "que_1")
      return json(true)
    }
    if (request.method === "POST" && url.pathname === "/session/ses_1/abort") return json(true)

    if (request.method === "GET" && url.pathname === "/event") {
      streamConnections++
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.add(controller)
          controller.enqueue(encoder.encode(frame({ type: "server.connected", properties: {} })))
        },
        cancel() {
          // client went away
        },
      })
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        },
      })
    }

    return new Response("not found", { status: 404 })
  }

  let server = Bun.serve({ port: 0, fetch: handleFetch })

  const api = createApiClient({ baseUrl: `http://127.0.0.1:${server.port}` })
  const control = new ControlPlane({ api, reconnectDelayMs: 0, ...options })

  return {
    server,
    port: () => server.port,
    api,
    control,
    requests,
    send,
    dropStreams,
    messageReads: () => messageReads,
    streamConnections: () => streamConnections,
    setText(text: string) {
      serverText = text
    },
    shutdown() {
      server.stop(true)
    },
    restart(port: number) {
      server = Bun.serve({ port, fetch: handleFetch })
    },
    async dispose() {
      control.dispose()
      try {
        server.stop(true)
      } catch {
        // already stopped by a test
      }
    },
  }
}

async function until(predicate: () => boolean, label: string, timeoutMs = 3_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await Bun.sleep(10)
  }
}

const harnesses: Array<Awaited<ReturnType<typeof createHarness>>> = []
afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.dispose()))
})

function harness(scenario: Scenario, options: { wake?: WakeOptions; now?: () => number } = {}) {
  const created = createHarness(scenario, options)
  harnesses.push(created)
  return created
}

describe("web control client — session flow", () => {
  test("project picker selects a worktree and scopes every later request", async () => {
    const h = harness({ messagesText: "" })
    await h.control.loadProjects()

    const projects = h.control.getSnapshot().projects
    expect(projects.map((project) => project.name)).toEqual(["NoCowboy demo", "Second workspace"])

    const selectionStart = h.requests.length
    await h.control.selectProject(projects[0])
    await until(() => h.streamConnections() === 1, "event stream connection")

    const later = h.requests.slice(selectionStart)
    expect(later.length).toBeGreaterThan(0)
    for (const request of later) {
      expect(request.headers[DIRECTORY_HEADER]).toBe(encodeURIComponent(WORKTREE))
    }
    expect(later.some((request) => request.path === "/session")).toBe(true)
    expect(later.some((request) => request.path === "/event")).toBe(true)
    expect(h.control.getSnapshot().directory).toBe(WORKTREE)
  })

  test("switching projects replaces the SSE subscription with the new directory", async () => {
    const h = harness({ messagesText: "" })
    await h.control.loadProjects()
    const projects = h.control.getSnapshot().projects

    await h.control.selectProject(projects[0])
    await until(() => h.streamConnections() === 1, "first event stream")
    const firstStream = h.requests.filter((request) => request.path === "/event").at(-1)
    expect(firstStream?.headers[DIRECTORY_HEADER]).toBe(encodeURIComponent(WORKTREE))

    const switchStart = h.requests.length
    await h.control.selectProject(projects[1])
    await until(() => h.streamConnections() === 2, "second event stream")

    const switched = h.requests.slice(switchStart)
    for (const request of switched) {
      expect(request.headers[DIRECTORY_HEADER]).toBe(encodeURIComponent("/tmp/nocowboy-other"))
    }
    expect(switched.some((request) => request.path === "/event")).toBe(true)
    expect(h.control.getSnapshot().directory).toBe("/tmp/nocowboy-other")
  })

  test("session list maps live status, model, cost and pending approvals", async () => {
    const h = harness({ messagesText: "" })
    await h.control.loadProjects()
    await h.control.selectProject(h.control.getSnapshot().projects[0])
    await until(() => h.control.getSnapshot().sessionsLoaded, "session list")

    let [row] = h.control.getSnapshot().sessions
    expect(row.id).toBe("ses_1")
    expect(row.status.type).toBe("busy")
    expect(row.model).toBe("anthropic/claude-sonnet-4")
    expect(row.cost).toBe(0.42)
    expect(row.pendingPermissions).toBe(2)
    expect(row.pendingQuestions).toBe(1)
    expect(row.pendingApprovals).toBe(3)

    h.send({ type: "session.status", properties: { sessionID: "ses_1", status: { type: "idle" } } })
    await until(() => h.control.getSnapshot().sessions[0]?.status.type === "idle", "live idle status")

    h.send({
      type: "message.updated",
      properties: {
        sessionID: "ses_1",
        info: { ...assistantInfo(0.75), id: "msg_assistant" },
      },
    })
    await until(() => h.control.getSnapshot().sessions[0]?.cost === 0.75, "live cost")
    ;[row] = h.control.getSnapshot().sessions
    expect(row.status.type).toBe("idle")
  })

  test("session view applies streamed parts and never polls while SSE is open", async () => {
    const h = harness({ messagesText: "" })
    await h.control.loadProjects()
    await h.control.selectProject(h.control.getSnapshot().projects[0])
    await h.control.openSession("ses_1")
    await until(() => h.control.getSnapshot().timeline.messages.length === 1, "initial session fetch")
    expect(h.messageReads()).toBe(1)

    h.send({
      id: "evt_text_start",
      type: "message.part.updated",
      properties: {
        sessionID: "ses_1",
        time: 1,
        part: textPart(""),
      },
    })
    h.send({
      id: "evt_delta_1",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_assistant", partID: "prt_text", field: "text", delta: "Hello " },
    })
    h.send({
      id: "evt_delta_2",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_assistant", partID: "prt_text", field: "text", delta: "from the stream" },
    })
    h.send({
      id: "evt_tool",
      type: "message.part.updated",
      properties: { sessionID: "ses_1", time: 2, part: toolPart() },
    })
    h.send({
      id: "evt_patch",
      type: "message.part.updated",
      properties: { sessionID: "ses_1", time: 3, part: patchPart() },
    })

    await until(
      () => h.control.getSnapshot().timeline.parts.prt_text?.text === "Hello from the stream",
      "streamed text",
    )
    const snapshot = h.control.getSnapshot()
    expect(snapshot.timeline.parts.prt_tool?.tool?.name).toBe("bash")
    expect(snapshot.timeline.parts.prt_tool?.tool?.output).toBe("README.md")
    expect(snapshot.timeline.parts.prt_patch?.files).toEqual(["src/parser.ts", "src/parser.test.ts"])
    expect(snapshot.timeline.parts.prt_patch?.type).toBe("patch")

    await Bun.sleep(50)
    expect(h.messageReads()).toBe(1)
    expect(h.streamConnections()).toBe(1)
  })

  test("approvals and abort hit the documented endpoints", async () => {
    const h = harness({ messagesText: "" })
    await h.control.loadProjects()
    await h.control.selectProject(h.control.getSnapshot().projects[0])
    await until(() => h.control.getSnapshot().sessionsLoaded, "session list")
    await h.control.openSession("ses_1")

    await h.control.allowPermission("per_1")
    await h.control.rejectPermission("per_2")
    await h.control.answerQuestion("que_1", [["Recursive descent"]])
    await h.control.abortSession("ses_1")

    const posts = h.requests.filter((request) => request.method === "POST")
    expect(posts.map((request) => request.path)).toEqual([
      "/permission/per_1/reply",
      "/permission/per_2/reply",
      "/question/que_1/reply",
      "/session/ses_1/abort",
    ])
    expect(posts[0].body).toEqual({ reply: "once" })
    expect(posts[1].body).toEqual({ reply: "reject" })
    expect(posts[2].body).toEqual({ answers: [["Recursive descent"]] })
    for (const request of posts) {
      expect(request.headers[DIRECTORY_HEADER]).toBe(encodeURIComponent(WORKTREE))
    }

    const snapshot = h.control.getSnapshot()
    expect(snapshot.permissions.map((item) => item.id)).toEqual([])
    expect(snapshot.questions).toEqual([])
  })

  test("a dropped SSE stream refetches the session and dedupes replayed parts", async () => {
    const h = harness({ messagesText: "" })
    await h.control.loadProjects()
    await h.control.selectProject(h.control.getSnapshot().projects[0])
    await h.control.openSession("ses_1")
    await until(() => h.messageReads() === 1, "initial fetch")

    h.send({
      id: "evt_start",
      type: "message.part.updated",
      properties: { sessionID: "ses_1", time: 1, part: textPart("") },
    })
    h.send({
      id: "evt_a",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_assistant", partID: "prt_text", field: "text", delta: "Hel" },
    })
    h.send({
      id: "evt_b",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_assistant", partID: "prt_text", field: "text", delta: "lo" },
    })
    await until(() => h.control.getSnapshot().timeline.parts.prt_text?.text === "Hello", "streamed prefix")

    // The server has the complete part; the stream is dropped mid-turn.
    h.setText("Hello world")
    h.dropStreams()

    await until(() => h.messageReads() === 2, "session refetch after drop")
    await until(() => h.control.getSnapshot().timeline.parts.prt_text?.text === "Hello world", "refetched text")
    await until(() => h.streamConnections() === 2, "SSE reconnect")

    // Overlapping replay: same delta event ids must be ignored, and a full part
    // update for the same part id must replace rather than append.
    h.send({
      id: "evt_a",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_assistant", partID: "prt_text", field: "text", delta: "Hel" },
    })
    h.send({
      id: "evt_b",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_assistant", partID: "prt_text", field: "text", delta: "lo" },
    })
    h.send({
      id: "evt_full",
      type: "message.part.updated",
      properties: { sessionID: "ses_1", time: 2, part: textPart("Hello world") },
    })
    h.send({
      id: "evt_c",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_assistant", partID: "prt_text", field: "text", delta: "!" },
    })

    await until(() => h.control.getSnapshot().timeline.parts.prt_text?.text === "Hello world!", "replay dedupe")

    const snapshot = h.control.getSnapshot()
    expect(snapshot.timeline.messages).toHaveLength(1)
    expect(snapshot.timeline.messages[0].partIDs).toEqual(["prt_text"])
    expect(Object.keys(snapshot.timeline.parts)).toEqual(["prt_text"])
    expect(h.messageReads()).toBe(2)
  })
})

describe("wake workstation — unreachable control server", () => {
  test("offers Wake only while unreachable and posts one authenticated wake per cooldown", async () => {
    const sidecarRequests: Array<{ method: string; path: string; headers: Record<string, string> }> = []
    const sidecar = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (request.method !== "POST" || url.pathname !== "/wake") {
          return new Response("not found", { status: 404 })
        }
        sidecarRequests.push({
          method: request.method,
          path: url.pathname,
          headers: Object.fromEntries(request.headers.entries()),
        })
        return Response.json({ sent: true })
      },
    })

    const clock = { value: 1_000_000 }
    const token = "phone-wake-secret-0123"
    const h = harness(
      { messagesText: "" },
      { wake: { url: `http://127.0.0.1:${sidecar.port}`, token }, now: () => clock.value },
    )

    try {
      await h.control.loadProjects()
      await h.control.selectProject(h.control.getSnapshot().projects[0])
      await until(() => h.control.getSnapshot().sessionsLoaded, "session list")
      expect(h.control.getSnapshot().unreachable).toBe(false)
      expect(h.control.getSnapshot().wake.available).toBe(false)

      // The workstation went to sleep: every control request now fails below HTTP.
      h.shutdown()
      await h.control.refreshSessions()
      expect(h.control.getSnapshot().unreachable).toBe(true)
      expect(h.control.getSnapshot().wake.available).toBe(true)

      await h.control.wakeWorkstation()
      expect(sidecarRequests).toHaveLength(1)
      expect(sidecarRequests[0].method).toBe("POST")
      expect(sidecarRequests[0].path).toBe("/wake")
      expect(sidecarRequests[0].headers.authorization).toBe(`Bearer ${token}`)
      expect(h.control.getSnapshot().wake.phase).toBe("sent")
      expect(h.control.getSnapshot().wake.retryAfterSeconds).toBe(30)

      // Client-side cooldown: repeated taps never reach the sidecar.
      await h.control.wakeWorkstation()
      expect(sidecarRequests).toHaveLength(1)

      clock.value += 30_000
      expect(h.control.getSnapshot().wake.retryAfterSeconds).toBe(0)
      await h.control.wakeWorkstation()
      expect(sidecarRequests).toHaveLength(2)
    } finally {
      sidecar.stop(true)
    }
  })

  test("hides Wake again on the first successful control request", async () => {
    const h = harness({ messagesText: "" }, { wake: { url: "http://127.0.0.1:1", token: "t" } })
    await h.control.loadProjects()
    await h.control.selectProject(h.control.getSnapshot().projects[0])
    await until(() => h.control.getSnapshot().sessionsLoaded, "session list")
    expect(h.control.getSnapshot().wake.available).toBe(false)

    const port = h.port()
    h.shutdown()
    await h.control.refreshSessions()
    expect(h.control.getSnapshot().unreachable).toBe(true)
    expect(h.control.getSnapshot().wake.available).toBe(true)

    h.restart(port)
    await h.control.refreshSessions()
    expect(h.control.getSnapshot().unreachable).toBe(false)
    expect(h.control.getSnapshot().wake.available).toBe(false)
  })
})
