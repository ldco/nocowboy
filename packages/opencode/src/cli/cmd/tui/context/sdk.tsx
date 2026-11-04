import { createNocowboyClient } from "@nocowboy/sdk/v2"
import type { GlobalEvent } from "@nocowboy/sdk/v2"
import { createSimpleContext } from "./helper"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { Flag } from "@nocowboy/core/flag/flag"
import { BuildIdentity } from "@/nocowboy/build-identity"
import { AttachRetry, probe } from "@/nocowboy/cli/cmd/tui/attach-retry"
import * as Log from "@nocowboy/core/util/log"
import { batch, onCleanup, onMount } from "solid-js"

const attachLog = Log.create({ service: "tui.attach" })

export type EventSource = {
  subscribe: (handler: (event: GlobalEvent) => void) => Promise<() => void>
}

export const { use: useSDK, provider: SDKProvider } = createSimpleContext({
  name: "SDK",
  init: (props: {
    url: string
    directory?: string
    fetch?: typeof fetch
    headers?: RequestInit["headers"]
    events?: EventSource
  }) => {
    const abort = new AbortController()
    let sse: AbortController | undefined

    function createSDK() {
      return createNocowboyClient({
        baseUrl: props.url,
        signal: abort.signal,
        directory: props.directory,
        fetch: props.fetch,
        headers: props.headers,
      })
    }

    let sdk = createSDK()

    const emitter = createGlobalEmitter<{
      event: GlobalEvent
    }>()
    // Client-side attach failures (build skew, foreign session, exhausted
    // retries). The app subscribes and shows one clear toast; the loop has
    // already stopped, so no socket is left behind.
    const attachErrors = createGlobalEmitter<{
      error: { message: string; permanent: boolean }
    }>()

    let queue: GlobalEvent[] = []
    let timer: Timer | undefined
    let last = 0
    const flush = () => {
      if (queue.length === 0) return
      const events = queue
      queue = []
      timer = undefined
      last = Date.now()
      // Batch all event emissions so all store updates result in a single render
      batch(() => {
        for (const event of events) {
          emitter.emit("event", event)
        }
      })
    }

    const handleEvent = (event: GlobalEvent) => {
      queue.push(event)
      const elapsed = Date.now() - last

      if (timer) return
      // If we just flushed recently (within 16ms), batch this with future events
      // Otherwise, process immediately to avoid latency
      if (elapsed < 16) {
        timer = setTimeout(flush, 16)
        return
      }
      flush()
    }

    function startSSE() {
      sse?.abort()
      const ctrl = new AbortController()
      sse = ctrl
      attachLog.info("attach started", {
        url: props.url,
        buildId: BuildIdentity.id(),
        directory: props.directory,
      })
      void AttachRetry.attachWithRetry<GlobalEvent>({
        signal: ctrl.signal,
        probe: () => {
          attachLog.info("attach probe", { url: props.url })
          return probe({ url: props.url, headers: props.headers, fetch: props.fetch })
        },
        connect: async () => {
          // sseMaxRetryAttempts=1 disables the generator's unbounded inner
          // retry; this loop owns the bounded policy.
          const events = await sdk.global.event({ signal: ctrl.signal, sseMaxRetryAttempts: 1 })
          if (Flag.NOCOWBOY_EXPERIMENTAL_WORKSPACES) {
            // Start syncing workspaces, it's important to do this after
            // we've started listening to events
            await sdk.sync.start().catch(() => {})
          }
          return events.stream as AsyncIterable<GlobalEvent>
        },
        onEvent: (event) => {
          handleEvent(event)
        },
        onError: (message, permanent) => {
          attachLog.warn("attach error", { message, permanent, url: props.url, buildId: BuildIdentity.id() })
          if (permanent) {
            if (timer) clearTimeout(timer)
            if (queue.length > 0) flush()
            attachErrors.emit("error", { message, permanent })
          }
        },
        log: {
          info: (message, data) => attachLog.info(message, { url: props.url, ...data }),
        },
      }).catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        attachLog.error("attach loop failed", { error: message, url: props.url })
        attachErrors.emit("error", { message, permanent: true })
      })
    }

    onMount(async () => {
      if (props.events) {
        const unsub = await props.events.subscribe(handleEvent)
        onCleanup(unsub)

        if (Flag.NOCOWBOY_EXPERIMENTAL_WORKSPACES) {
          // Start syncing workspaces, it's important to do this after
          // we've started listening to events
          await sdk.sync.start().catch(() => {})
        }
      } else {
        startSSE()
      }
    })

    onCleanup(() => {
      abort.abort()
      sse?.abort()
      if (timer) clearTimeout(timer)
    })

    return {
      get client() {
        return sdk
      },
      directory: props.directory,
      event: emitter,
      attachError: attachErrors,
      fetch: props.fetch ?? fetch,
      url: props.url,
    }
  },
})
