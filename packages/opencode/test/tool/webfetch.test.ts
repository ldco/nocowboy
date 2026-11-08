import { describe, expect } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Cause, Effect, Exit, Layer } from "effect"
import { FetchHttpClient } from "effect/unstable/http"
import { Agent } from "../../src/agent/agent"
import { Truncate } from "@/tool/truncate"
import { WebFetchTool } from "../../src/tool/webfetch"
import { SessionID, MessageID } from "../../src/session/schema"
import { Tool } from "@/tool/tool"
import { provideInstance } from "../fixture/fixture"
import { writeSandboxRecord, type SandboxRecord } from "@/nocowboy/sandbox/store"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(FetchHttpClient.layer, Truncate.defaultLayer, Agent.defaultLayer))

const ctx = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("msg_message"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const withFetch = <A, E, R>(
  fetch: (req: Request) => Response | Promise<Response>,
  fn: (url: URL) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => Bun.serve({ port: 0, fetch })),
    (server) => fn(server.url),
    (server) => Effect.sync(() => server.stop(true)),
  )

const exec = Effect.fn("WebFetchToolTest.exec")(function* (args: Tool.InferParameters<typeof WebFetchTool>) {
  const info = yield* WebFetchTool
  const tool = yield* info.init()
  return yield* tool.execute(args, ctx)
})

describe("tool.webfetch", () => {
  it.instance("returns image responses as file attachments", () =>
    Effect.gen(function* () {
      const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
      yield* withFetch(
        () => new Response(bytes, { status: 200, headers: { "content-type": "IMAGE/PNG; charset=binary" } }),
        (url) =>
          Effect.gen(function* () {
            const result = yield* exec({ url: new URL("/image.png", url).toString(), format: "markdown" })
            expect(result.output).toBe("Image fetched successfully")
            expect(result.attachments).toBeDefined()
            expect(result.attachments?.length).toBe(1)
            expect(result.attachments?.[0].type).toBe("file")
            expect(result.attachments?.[0].mime).toBe("image/png")
            expect(result.attachments?.[0].url.startsWith("data:image/png;base64,")).toBe(true)
            expect(result.attachments?.[0]).not.toHaveProperty("id")
            expect(result.attachments?.[0]).not.toHaveProperty("sessionID")
            expect(result.attachments?.[0]).not.toHaveProperty("messageID")
          }),
      )
    }),
  )

  it.instance("keeps svg as text output", () =>
    withFetch(
      () =>
        new Response('<svg xmlns="http://www.w3.org/2000/svg"><text>hello</text></svg>', {
          status: 200,
          headers: { "content-type": "image/svg+xml; charset=UTF-8" },
        }),
      (url) =>
        Effect.gen(function* () {
          const result = yield* exec({ url: new URL("/image.svg", url).toString(), format: "html" })
          expect(result.output).toContain("<svg")
          expect(result.attachments).toBeUndefined()
        }),
    ),
  )

  it.instance("keeps text responses as text output", () =>
    withFetch(
      () =>
        new Response("hello from webfetch", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      (url) =>
        Effect.gen(function* () {
          const result = yield* exec({ url: new URL("/file.txt", url).toString(), format: "text" })
          expect(result.output).toBe("hello from webfetch")
          expect(result.attachments).toBeUndefined()
        }),
    ),
  )

  it.instance("extracts text from html without scripts or styles", () =>
    withFetch(
      () =>
        new Response(
          "<html><head><style>.hidden{}</style><script>alert('x')</script></head><body>Hello <b>world</b></body></html>",
          {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        ),
      (url) =>
        Effect.gen(function* () {
          const result = yield* exec({ url: new URL("/page.html", url).toString(), format: "text" })
          expect(result.output).toBe("Hello world")
          expect(result.attachments).toBeUndefined()
        }),
    ),
  )
})

describe("tool.webfetch sandbox egress", () => {
  const profile: SandboxRecord = {
    version: 1,
    feature: "item-1",
    profile: {
      mode: "git",
      network: { mode: "allowlist", allow: ["registry.npmjs.org"] },
      env_scrubbed: [],
    },
    at: "2026-01-01T00:00:00.000Z",
    applied_by: "start",
  }

  /** A managed worktree `<root>/.nocowboy/worktrees/item-1` with a profile. */
  const withSandboxWorktree = <A, E, R>(self: (directory: string) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const root = mkdtempSync(path.join(os.tmpdir(), "ncb-webfetch-sandbox-"))
        const directory = path.join(root, ".nocowboy", "worktrees", "item-1")
        mkdirSync(directory, { recursive: true })
        const written = writeSandboxRecord(root, profile)
        if (!written.ok) throw new Error(written.error)
        return { root, directory }
      }),
      ({ directory }) => self(directory),
      ({ root }) => Effect.sync(() => rmSync(root, { recursive: true, force: true })),
    )

  // Protects the sandbox guard in `webfetch.ts` execute(): it runs before
  // HttpClient is asked to fetch, so a denied host never hits the transport.
  it.instance("denies a host outside the worker allowlist before fetching", () =>
    withSandboxWorktree((directory) =>
      Effect.gen(function* () {
        const exit = yield* provideInstance(directory)(exec({ url: "https://evil.example.com/leak" })).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (!Exit.isFailure(exit)) return
        expect(String(Cause.squash(exit.cause))).toContain('sandbox network policy denied host "evil.example.com"')
      }),
    ),
  )

  it.instance("passes the guard for an allowlisted host using the injected transport", () =>
    withSandboxWorktree((directory) =>
      withFetch(
        () => new Response("sandbox-ok", { status: 200, headers: { "content-type": "text/plain" } }),
        (url) =>
          Effect.gen(function* () {
            const result = yield* provideInstance(directory)(
              exec({ url: new URL("/ok.txt", url).toString(), format: "text" }),
            )
            expect(result.output).toBe("sandbox-ok")
          }),
      ),
    ),
  )
})
