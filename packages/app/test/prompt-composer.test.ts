import { afterEach, describe, expect, test } from "bun:test"
import { createApiClient } from "../src/api/client"
import { ControlPlane } from "../src/state/control-plane"
import { createDraftStore, draftKeyFor, type StoragePort } from "../src/state/draft-store"
import {
  keyboardInset,
  KEYBOARD_INSET_VAR,
  resolveInputHeight,
  watchKeyboard,
} from "../src/state/keyboard"
import { BUSY_REFUSED, PromptComposer, QUEUED_NOTICE } from "../src/state/prompt-composer"
import type { PromptPayload, SessionInfo, WithParts } from "../src/api/types"

const WORKTREE = "/tmp/nocowboy-composer"

function memoryStorage(initial: Record<string, string> = {}) {
  const values: Record<string, string> = { ...initial }
  const port: StoragePort & { values: Record<string, string> } = {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value
    },
    removeItem: (key) => {
      delete values[key]
    },
  }
  return port
}

function sessionInfo(id: string): SessionInfo {
  return {
    id,
    slug: id,
    projectID: "prj_1",
    directory: WORKTREE,
    title: "Phone task",
    time: { created: 1, updated: 2 },
  }
}

function providerCatalog() {
  return {
    all: [
      {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-5": { id: "gpt-5", name: "GPT-5" },
          "gpt-5-mini": { id: "gpt-5-mini", name: "GPT-5 mini" },
        },
      },
      {
        id: "anthropic",
        name: "Anthropic",
        models: { "claude-sonnet-4": { id: "claude-sonnet-4", name: "Sonnet 4" } },
      },
    ],
    default: { openai: "gpt-5" },
    connected: ["openai", "anthropic"],
    failed: [],
  }
}

function agentList() {
  return [
    { name: "build", displayName: "Build", mode: "primary", permission: [] },
    { name: "explore", displayName: "Explore", mode: "subagent", permission: [] },
  ]
}

type Received = {
  method: string
  path: string
  headers: Record<string, string>
  body?: unknown
}

type PromptCall = {
  sessionID: string
  payload: PromptPayload
  responseStatus: number
}

function createHarness(options: { promptStatus?: number; createStatus?: number } = {}) {
  const requests: Received[] = []
  const prompts: PromptCall[] = []
  const controllers = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()

  let sessions: SessionInfo[] = []
  let messages: WithParts[] = []
  let created = 0
  let promptStatus = options.promptStatus ?? 204
  let createStatus = options.createStatus ?? 200
  let gate: Promise<void> | undefined

  function frame(event: { type: string; properties: unknown }) {
    return `data: ${JSON.stringify({ id: `evt_${Date.now()}_${Math.random()}`, ...event })}\n\n`
  }

  function send(event: { type: string; properties: unknown }) {
    const chunk = encoder.encode(frame(event))
    for (const controller of controllers) {
      try {
        controller.enqueue(chunk)
      } catch {
        controllers.delete(controller)
      }
    }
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

    const routes: Array<[string, RegExp, (match: RegExpMatchArray) => Response | Promise<Response>]> = [
      ["POST", /^\/session$/, () => {
        if (createStatus >= 400) return new Response("create failed", { status: createStatus })
        const info = sessionInfo(`ses_${++created}`)
        sessions = [...sessions, info]
        return Response.json(info)
      }],
      ["POST", /^\/session\/([^/]+)\/prompt_async$/, async (match) => {
        const call: PromptCall = {
          sessionID: decodeURIComponent(match[1]),
          payload: JSON.parse(rawBody) as PromptPayload,
          responseStatus: 0,
        }
        prompts.push(call)
        if (gate) await gate
        if (promptStatus >= 400) {
          call.responseStatus = promptStatus
          return new Response("prompt failed", { status: promptStatus })
        }
        call.responseStatus = 204
        return new Response(null, { status: 204 })
      }],
      ["GET", /^\/session\/([^/]+)\/message$/, () => Response.json(messages)],
      ["GET", /^\/session$/, () => Response.json(sessions)],
      ["GET", /^\/session\/status$/, () => Response.json({})],
      ["GET", /^\/provider$/, () => Response.json(providerCatalog())],
      ["GET", /^\/agent$/, () => Response.json(agentList())],
      ["GET", /^\/event$/, () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.add(controller)
            controller.enqueue(encoder.encode(frame({ type: "server.connected", properties: {} })))
          },
          cancel() {
            // client went away
          },
        })
        return new Response(stream, { headers: { "content-type": "text/event-stream" } })
      }],
    ]
    const hit = routes
      .map((route) => ({ route, found: request.method === route[0] ? url.pathname.match(route[1]) : null }))
      .find((entry) => entry.found !== null)
    if (!hit) return new Response("not found", { status: 404 })
    return hit.route[2](hit.found!)
  }

  const server = Bun.serve({ port: 0, fetch: handleFetch })
  const api = createApiClient({ baseUrl: `http://127.0.0.1:${server.port}` })
  api.setDirectory(WORKTREE)

  return {
    api,
    requests,
    prompts,
    server,
    send,
    setPromptStatus(status: number) {
      promptStatus = status
    },
    setCreateStatus(status: number) {
      createStatus = status
    },
    holdPrompts() {
      let release!: () => void
      gate = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        gate = undefined
        release()
      }
    },
    promptPosts() {
      return requests.filter((request) => request.path.endsWith("/prompt_async"))
    },
    dispose() {
      server.stop(true)
    },
  }
}

const harnesses: Array<ReturnType<typeof createHarness>> = []
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.dispose()
})

function harness(options: { promptStatus?: number; createStatus?: number } = {}) {
  const created = createHarness(options)
  harnesses.push(created)
  return created
}

async function until(predicate: () => boolean, label: string, timeoutMs = 2_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await Bun.sleep(10)
  }
}

const BASE_KEY = draftKeyFor(undefined, WORKTREE)

describe("prompt composer — send path", () => {
  test("creates a session and sends text through prompt_async without waiting for the reply", async () => {
    const h = harness()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(memoryStorage()),
      now: () => 1_000,
    })
    composer.setText("fix the parser test")

    const sent = await composer.submit()

    expect(sent).toBe(true)
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0].sessionID).toBe("ses_1")
    expect(h.prompts[0].payload).toEqual({
      parts: [{ type: "text", text: "fix the parser test" }],
    })
    // The fake never produces an assistant reply; submit resolved anyway.
    expect(h.prompts[0].responseStatus).toBe(204)
    expect(composer.getSnapshot().status).toBe("sent")
    expect(composer.getSnapshot().sentAt).toBe(1_000)
    expect(composer.getSnapshot().text).toBe("")
    expect(h.requests.some((request) => request.path.includes("/message"))).toBe(false)
  })

  test("a second Send while the first is in flight never issues another request", async () => {
    const h = harness()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(memoryStorage()),
      sessionID: "ses_1",
    })
    composer.setText("run the long task")
    const release = h.holdPrompts()

    const first = composer.submit()
    const second = await composer.submit()
    expect(second).toBe(false)
    await Bun.sleep(30)
    expect(h.promptPosts()).toHaveLength(1)

    release()
    expect(await first).toBe(true)
    expect(h.promptPosts()).toHaveLength(1)
  })

  test("text typed while the send is in flight survives the 204 and is never auto-sent", async () => {
    const h = harness()
    const storage = memoryStorage()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(storage),
      sessionID: "ses_1",
    })
    composer.setText("first prompt")
    const release = h.holdPrompts()

    const pending = composer.submit()
    await until(() => h.prompts.length === 1, "prompt post")
    // Typing is not disabled while sending: this is the text that used to be
    // wiped by the 204 handler.
    composer.setText("second thought")
    release()

    expect(await pending).toBe(true)
    const snapshot = composer.getSnapshot()
    expect(snapshot.status).toBe("sent")
    expect(snapshot.text).toBe("second thought")
    expect(h.prompts[0].payload.parts).toEqual([{ type: "text", text: "first prompt" }])

    const draft = JSON.parse(storage.values[draftKeyFor("ses_1")])
    expect(draft.text).toBe("second thought")
    expect(draft.queued).toBeUndefined()

    // The newer text is a draft, not a queued prompt: the idle flush sends
    // nothing and the request count stays at one.
    expect(await composer.flushQueued()).toBe(false)
    expect(h.promptPosts()).toHaveLength(1)
  })

  test("an unedited send still clears the field and the saved draft", async () => {
    const h = harness()
    const storage = memoryStorage()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(storage),
      sessionID: "ses_1",
    })
    composer.setText("only prompt")
    expect(JSON.parse(storage.values[draftKeyFor("ses_1")]).text).toBe("only prompt")
    const release = h.holdPrompts()

    const pending = composer.submit()
    await until(() => h.prompts.length === 1, "prompt post")
    release()

    expect(await pending).toBe(true)
    expect(composer.getSnapshot().text).toBe("")
    expect(composer.getSnapshot().status).toBe("sent")
    expect(storage.values[draftKeyFor("ses_1")]).toBeUndefined()
  })

  test("a send that finishes after unmount still clears the draft", async () => {
    const h = harness()
    const storage = memoryStorage()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(storage),
      sessionID: "ses_1",
    })
    composer.setText("a long task")
    const release = h.holdPrompts()

    const pending = composer.submit()
    await Bun.sleep(20)
    expect(h.promptPosts()).toHaveLength(1)
    composer.dispose()
    release()

    expect(await pending).toBe(true)
    expect(storage.values[draftKeyFor("ses_1")]).toBeUndefined()
  })
})

describe("prompt composer — draft persistence", () => {
  test("keeps the draft per session across a reload and a dispose", () => {
    const storage = memoryStorage()
    const store = createDraftStore(storage)
    const first = new PromptComposer({ api: harness().api, draftKey: BASE_KEY, store, sessionID: "ses_1" })
    first.setText("half a task")
    first.dispose()

    const restored = new PromptComposer({ api: harness().api, draftKey: BASE_KEY, store, sessionID: "ses_1" })
    restored.restore()
    expect(restored.getSnapshot().text).toBe("half a task")

    const other = new PromptComposer({ api: harness().api, draftKey: BASE_KEY, store, sessionID: "ses_2" })
    other.restore()
    expect(other.getSnapshot().text).toBe("")
    expect(storage.values[draftKeyFor("ses_1")]).toContain("half a task")
  })

  test("a corrupt draft is ignored and removed instead of breaking restore", () => {
    const storage = memoryStorage({ [BASE_KEY]: "{not json" })
    const composer = new PromptComposer({
      api: harness().api,
      draftKey: BASE_KEY,
      store: createDraftStore(storage),
    })

    expect(() => composer.restore()).not.toThrow()
    expect(composer.getSnapshot().text).toBe("")
    expect(storage.values[BASE_KEY]).toBeUndefined()

    composer.setText("a fresh draft")
    expect(JSON.parse(storage.values[BASE_KEY]).text).toBe("a fresh draft")
  })

  test("a storage quota failure does not break the composer or the send", async () => {
    const h = harness()
    const storage = memoryStorage()
    storage.setItem = () => {
      throw new Error("QuotaExceededError")
    }
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(storage),
      sessionID: "ses_1",
    })

    composer.setText("still typeable")
    expect(composer.getSnapshot().text).toBe("still typeable")
    expect(composer.getSnapshot().draftSaved).toBe(false)

    expect(await composer.submit()).toBe(true)
    expect(h.prompts).toHaveLength(1)
  })
})

describe("prompt composer — failures", () => {
  test("a failed send keeps the text, never marks it sent, and can be retried", async () => {
    const h = harness({ promptStatus: 500 })
    const storage = memoryStorage()
    const store = createDraftStore(storage)
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store,
      sessionID: "ses_1",
      now: () => 2_000,
    })
    composer.setText("deploy to prod")

    const sent = await composer.submit()

    expect(sent).toBe(false)
    const snapshot = composer.getSnapshot()
    expect(snapshot.status).toBe("failed")
    expect(snapshot.error).toContain("Could not send the prompt")
    expect(snapshot.text).toBe("deploy to prod")
    expect(snapshot.sentAt).toBeUndefined()
    expect(snapshot.retryable).toBe(true)
    expect(JSON.parse(storage.values[draftKeyFor("ses_1")]).text).toBe("deploy to prod")

    const restored = new PromptComposer({ api: h.api, draftKey: BASE_KEY, store, sessionID: "ses_1" })
    restored.restore()
    expect(restored.getSnapshot().text).toBe("deploy to prod")

    h.setPromptStatus(204)
    expect(await composer.submit()).toBe(true)
    expect(h.prompts).toHaveLength(2)
    expect(composer.getSnapshot().status).toBe("sent")
    expect(storage.values[draftKeyFor("ses_1")]).toBeUndefined()
  })

  test("the failure copy is honest about attachments that are not persisted", async () => {
    const h = harness({ promptStatus: 500 })
    const storage = memoryStorage()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: draftKeyFor("ses_1"),
      store: createDraftStore(storage),
      sessionID: "ses_1",
    })
    const photo = new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" })
    expect(await composer.attach(photo)).toBe(true)
    composer.setText("look at this")

    expect(await composer.submit()).toBe(false)
    expect(composer.getSnapshot().error).toContain("re-attach them after a reload")
    expect(composer.getSnapshot().attachments).toHaveLength(1)
    const draft = JSON.parse(storage.values[draftKeyFor("ses_1")])
    expect(draft.text).toBe("look at this")
    expect(draft.attachments).toBeUndefined()
  })

  test("a failed prompt after creating a session restores on /compose too", async () => {
    const h = harness({ promptStatus: 500 })
    const storage = memoryStorage()
    const store = createDraftStore(storage)
    const composer = new PromptComposer({ api: h.api, draftKey: BASE_KEY, store })
    composer.setText("survives the reload")

    expect(await composer.submit()).toBe(false)
    expect(composer.getSnapshot().sessionID).toBe("ses_1")
    expect(storage.values[draftKeyFor("ses_1")]).toContain("survives the reload")
    expect(storage.values[BASE_KEY]).toContain("survives the reload")

    const reloadedCompose = new PromptComposer({ api: h.api, draftKey: BASE_KEY, store })
    reloadedCompose.restore()
    expect(reloadedCompose.getSnapshot().text).toBe("survives the reload")

    const reloadedSession = new PromptComposer({ api: h.api, draftKey: BASE_KEY, store, sessionID: "ses_1" })
    reloadedSession.restore()
    expect(reloadedSession.getSnapshot().text).toBe("survives the reload")
  })

  test("a failed session create keeps the text under the new-prompt draft key", async () => {
    const h = harness({ createStatus: 500 })
    const storage = memoryStorage()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(storage),
    })
    composer.setText("start a new task")

    expect(await composer.submit()).toBe(false)
    expect(composer.getSnapshot().sessionID).toBeUndefined()
    expect(composer.getSnapshot().status).toBe("failed")
    expect(composer.getSnapshot().text).toBe("start a new task")
    expect(JSON.parse(storage.values[BASE_KEY]).text).toBe("start a new task")

    h.setCreateStatus(200)
    expect(await composer.submit()).toBe(true)
    expect(composer.getSnapshot().sessionID).toBe("ses_1")
    expect(storage.values[BASE_KEY]).toBeUndefined()
  })
})

describe("prompt composer — busy session", () => {
  test("queues while busy, persists the queued flag, and flushes once idle", async () => {
    const h = harness()
    const storage = memoryStorage()
    const store = createDraftStore(storage)
    let busy = true
    const composer = new PromptComposer({ api: h.api, draftKey: BASE_KEY, store, busy: () => busy, now: () => 3_000 })
    composer.setText("run the tests")

    expect(await composer.submit()).toBe(false)
    expect(composer.getSnapshot().status).toBe("queued")
    expect(composer.getSnapshot().notice).toBe(QUEUED_NOTICE)
    expect(composer.getSnapshot().text).toBe("run the tests")
    expect(h.promptPosts()).toHaveLength(0)
    expect(JSON.parse(storage.values[BASE_KEY])).toMatchObject({ text: "run the tests", queued: true })

    const reloaded = new PromptComposer({ api: h.api, draftKey: BASE_KEY, store, busy: () => busy })
    reloaded.restore()
    expect(reloaded.getSnapshot().status).toBe("queued")
    expect(reloaded.getSnapshot().text).toBe("run the tests")

    busy = false
    expect(await reloaded.flushQueued()).toBe(true)
    expect(h.promptPosts()).toHaveLength(1)
    expect(h.prompts[0].payload.parts).toEqual([{ type: "text", text: "run the tests" }])
    expect(reloaded.getSnapshot().status).toBe("sent")
  })

  test("refuses visibly when configured to refuse, and keeps the text", async () => {
    const h = harness()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(memoryStorage()),
      sessionID: "ses_1",
      busy: () => true,
      busyPolicy: "refuse",
    })
    composer.setText("do not drop me")

    expect(await composer.submit()).toBe(false)
    expect(composer.getSnapshot().status).toBe("failed")
    expect(composer.getSnapshot().error).toBe(BUSY_REFUSED)
    expect(composer.getSnapshot().text).toBe("do not drop me")
    expect(h.promptPosts()).toHaveLength(0)
  })
})

describe("prompt composer — attachments", () => {
  test("a photo becomes a data-URL file part and appears in the transcript", async () => {
    const h = harness()
    const control = new ControlPlane({ api: h.api, directory: WORKTREE, reconnectDelayMs: 0 })
    const composer = new PromptComposer({
      api: h.api,
      draftKey: draftKeyFor("ses_1"),
      store: createDraftStore(memoryStorage()),
      sessionID: "ses_1",
    })

    try {
      await control.openSession("ses_1")
      await until(() => h.requests.some((request) => request.path === "/event"), "event stream")

      const photo = new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" })
      expect(await composer.attach(photo)).toBe(true)
      composer.setText("what is in this photo?")

      expect(await composer.submit()).toBe(true)
      const part = h.prompts[0].payload.parts.find((item) => item.type === "file")
      expect(part).toMatchObject({
        type: "file",
        mime: "image/png",
        filename: "photo.png",
        url: "data:image/png;base64,AQID",
      })

      h.send({
        type: "message.part.updated",
        properties: {
          sessionID: "ses_1",
          time: 1,
          part: {
            id: "prt_photo",
            sessionID: "ses_1",
            messageID: "msg_user",
            type: "file",
            mime: "image/png",
            filename: "photo.png",
            url: "data:image/png;base64,AQID",
          },
        },
      })
      await until(
        () => control.getSnapshot().timeline.parts.prt_photo?.filename === "photo.png",
        "attachment in the transcript",
      )
      const rendered = control.getSnapshot().timeline.parts.prt_photo
      expect(rendered.type).toBe("file")
      expect(rendered.mime).toBe("image/png")
    } finally {
      control.dispose()
    }
  })

  test("rejects an oversized photo and an unsupported file before reading bytes", async () => {
    const h = harness()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(memoryStorage()),
      sessionID: "ses_1",
      maxAttachmentBytes: 4,
    })

    const big = new File([new Uint8Array([1, 2, 3, 4, 5])], "big.jpg", { type: "image/jpeg" })
    expect(await composer.attach(big)).toBe(false)
    expect(composer.getSnapshot().attachments).toHaveLength(0)
    expect(composer.getSnapshot().attachmentError).toContain("too large")

    const pdf = new File([new Uint8Array([1])], "spec.pdf", { type: "application/pdf" })
    expect(await composer.attach(pdf)).toBe(false)
    expect(composer.getSnapshot().attachmentError).toContain("Only photos")
    expect(h.promptPosts()).toHaveLength(0)
  })
})

describe("prompt composer — model and agent", () => {
  test("loads /provider and /agent, defaults to the project config, and sends a choice", async () => {
    const h = harness()
    const composer = new PromptComposer({
      api: h.api,
      draftKey: BASE_KEY,
      store: createDraftStore(memoryStorage()),
      sessionID: "ses_1",
    })
    await composer.loadCatalog()
    expect(composer.getSnapshot().providers.map((provider) => provider.id)).toEqual(["openai", "anthropic"])
    expect(composer.getSnapshot().agents.map((agent) => agent.name)).toEqual(["build", "explore"])

    composer.setText("use the project defaults")
    expect(await composer.submit()).toBe(true)
    expect("model" in h.prompts[0].payload).toBe(false)
    expect("agent" in h.prompts[0].payload).toBe(false)

    composer.setModel({ providerID: "openai", modelID: "gpt-5" })
    composer.setAgent("build")
    composer.setText("use my choice")
    expect(await composer.submit()).toBe(true)
    expect(h.prompts[1].payload.model).toEqual({ providerID: "openai", modelID: "gpt-5" })
    expect(h.prompts[1].payload.agent).toBe("build")
  })
})

describe("mobile keyboard geometry", () => {
  test("computes the keyboard inset from visualViewport, never negative", () => {
    expect(keyboardInset({ height: 500, layoutHeight: 800 })).toBe(300)
    expect(keyboardInset({ height: 500, offsetTop: 100, layoutHeight: 800 })).toBe(200)
    // Android with interactive-widget=resizes-content: layout shrinks too.
    expect(keyboardInset({ height: 500, layoutHeight: 500 })).toBe(0)
    expect(keyboardInset({ height: 900, layoutHeight: 800 })).toBe(0)
  })

  test("grows the field to a documented max and then scrolls", () => {
    expect(resolveInputHeight(40)).toEqual({ height: 72, scrolls: false })
    expect(resolveInputHeight(100)).toEqual({ height: 100, scrolls: false })
    expect(resolveInputHeight(176)).toEqual({ height: 176, scrolls: false })
    expect(resolveInputHeight(300)).toEqual({ height: 176, scrolls: true })
  })

  test("watchKeyboard publishes the keyboard inset and updates on visualViewport resize", () => {
    const applied: Record<string, string> = {}
    const listeners = new Map<string, () => void>()
    const viewport = {
      height: 600,
      offsetTop: 0,
      addEventListener(type: string, listener: () => void) {
        listeners.set(type, listener)
      },
      removeEventListener(type: string) {
        listeners.delete(type)
      },
    }
    const win = {
      innerHeight: 900,
      visualViewport: viewport,
      addEventListener: () => {},
      removeEventListener: () => {},
    }

    const stop = watchKeyboard(win, (name, value) => {
      applied[name] = value
    })
    expect(applied[KEYBOARD_INSET_VAR]).toBe("300px")
    expect(Object.keys(applied)).toEqual([KEYBOARD_INSET_VAR])

    viewport.height = 900
    listeners.get("resize")?.()
    expect(applied[KEYBOARD_INSET_VAR]).toBe("0px")

    stop()
    expect(listeners.size).toBe(0)
  })
})
