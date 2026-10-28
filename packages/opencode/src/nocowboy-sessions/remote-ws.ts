import { RemoteProtocol } from "@/nocowboy-sessions/remote-protocol"

export namespace RemoteWS {
  export type SessionInfo = RemoteProtocol.SessionInfo

  export type Options = {
    url: string
    getToken: () => Promise<string | undefined>
    getSessions: () => Promise<{ sessions: SessionInfo[]; focused?: string[]; open?: string[] }>
    log: {
      info: (...args: any[]) => void
      error: (...args: any[]) => void
      warn: (...args: any[]) => void
    }
    onMessage?: (msg: RemoteProtocol.Inbound) => void
    onOpen?: () => void
    onDisconnect?: () => void
    /** Called with a human-readable reason whenever the relay fails or drops. */
    onError?: (message: string) => void
    /** Called before every reconnect attempt with the bounded delay. */
    onReconnect?: (info: { attempt: number; delayMs: number; maxDelayMs: number }) => void
    /** Reconnect backoff bounds. Defaults: 1000ms initial, 60000ms cap. */
    backoff?: { initial?: number; max?: number }
    heartbeat?: number
    /** Wraps callbacks that need to run in a specific async context (e.g. Instance.provide) */
    withContext?: <R>(fn: () => R) => Promise<R> | R
    /** Called when the server permanently closes the connection (e.g. auth failure, conflict) */
    onClose?: (code: number, reason: string) => void
    /** Inactivity timeout in ms — force-close if no inbound message within this window */
    timeout?: number
  }

  export type Connection = {
    readonly connectionId: string
    send(msg: RemoteProtocol.Outbound): void
    heartbeat(): Promise<void>
    close(): void
    readonly connected: boolean
  }

  type Timer = ReturnType<typeof setTimeout>

  function errorText(error: unknown): string {
    if (error instanceof Error) return error.message || error.name
    return String(error)
  }

  function closeText(event: { code: number; reason: string }): string {
    return event.reason ? `code ${event.code}: ${event.reason}` : `code ${event.code}`
  }

  export function connect(options: Options): Connection {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(options.url)
    } catch {
      throw new Error(
        `RemoteWS: invalid gateway URL "${options.url}". Expected an absolute ws:// or wss:// URL.`,
      )
    }
    if ((parsedUrl.protocol !== "ws:" && parsedUrl.protocol !== "wss:") || !parsedUrl.hostname) {
      throw new Error(
        `RemoteWS: invalid gateway URL "${options.url}". Expected an absolute ws:// or wss:// URL.`,
      )
    }

    const interval = options.heartbeat ?? 10_000
    const connectionId = crypto.randomUUID()
    const withContext = options.withContext ?? ((fn) => fn())
    const initialBackoff = Math.max(1, Math.floor(options.backoff?.initial ?? 1_000))
    const maxBackoff = Math.max(initialBackoff, Math.floor(options.backoff?.max ?? 60_000))
    let ws: WebSocket | undefined
    let backoff = initialBackoff
    let attempt = 0
    let timer: Timer | undefined
    let beat: Timer | undefined
    let closed = false
    const buffer: string[] = []
    let beating: Promise<void> | undefined
    let queued = false

    function reportError(message: string) {
      options.onError?.(message)
    }

    function heartbeat(): Promise<void> {
      queued = true
      if (beating) return beating

      const current = Promise.resolve(
        withContext(async () => {
          while (queued && !closed) {
            queued = false
            const sessions = await options.getSessions()
            if (closed) return
            send({ type: "heartbeat", ...sessions })
          }
        }),
      ).finally(() => {
        beating = undefined
        if (!queued || closed) return
        void heartbeat().catch((err) => {
          const message = errorText(err)
          options.log.error("remote-ws heartbeat failed", { error: message })
          reportError(`heartbeat failed: ${message}`)
        })
      })
      beating = current
      return current
    }

    function startHeartbeat() {
      stopHeartbeat()
      beat = setInterval(() => {
        void heartbeat().catch((err) => {
          const message = errorText(err)
          options.log.error("remote-ws heartbeat failed", { error: message })
          reportError(`heartbeat failed: ${message}`)
        })
      }, interval)
    }

    function stopHeartbeat() {
      if (beat) clearInterval(beat)
      beat = undefined
    }

    let activity = Date.now()
    let watchdog: Timer | undefined
    const timeout = options.timeout ?? 30_000

    function startWatchdog() {
      stopWatchdog()
      watchdog = setInterval(
        () => {
          if (Date.now() - activity > timeout) {
            options.log.warn("remote-ws activity timeout, forcing reconnect")
            stopWatchdog()
            ws?.close(4000, "activity timeout")
          }
        },
        Math.min(interval, timeout),
      )
    }

    function stopWatchdog() {
      if (watchdog) clearInterval(watchdog)
      watchdog = undefined
    }

    async function open() {
      if (closed) return
      attempt += 1
      options.log.info("remote-ws connect attempt", {
        attempt,
        backoffMs: backoff,
        maxBackoffMs: maxBackoff,
      })

      let token: string | undefined
      try {
        token = await options.getToken()
      } catch (err) {
        const message = `credential lookup failed: ${errorText(err)}`
        options.log.error("remote-ws token lookup failed", { error: errorText(err) })
        reportError(message)
        schedule()
        return
      }
      if (closed) return
      if (!token) {
        options.log.warn("remote-ws no token, will retry", { attempt })
        reportError("no NoCowboy credentials available for the relay")
        schedule()
        return
      }
      const endpoint = `${options.url}/api/user/cli?token=${encodeURIComponent(token)}&connectionId=${connectionId}`
      options.log.info("remote-ws connecting", {
        attempt,
        connectionId,
        endpoint: endpoint.replace(/token=[^&]+/, "token=***"),
      })
      ws = new WebSocket(endpoint)

      ws.onopen = () => {
        options.log.info("remote-ws connected", { attempt, buffered: buffer.length })
        void withContext(() => options.onOpen?.())
        backoff = initialBackoff
        for (const msg of buffer) ws!.send(msg)
        buffer.length = 0
        activity = Date.now()
        startHeartbeat()
        startWatchdog()
      }

      ws.onmessage = (event) => {
        activity = Date.now()
        const raw = String(event.data)
        let json: unknown
        try {
          json = JSON.parse(raw)
        } catch {
          options.log.warn("remote-ws invalid JSON", { bytes: raw.length })
          return
        }
        const preview = RemoteProtocol.Preview.safeParse(json)
        options.log.info("remote-ws received", { bytes: raw.length, ...preview.data })
        const parsed = RemoteProtocol.Inbound.safeParse(json)
        if (!parsed.success) {
          options.log.warn("remote-ws message parse failed", { error: parsed.error })
          return
        }
        options.onMessage?.(parsed.data)
      }

      ws.onclose = (event) => {
        options.log.info("remote-ws closed", { code: event.code, reason: event.reason })
        ws = undefined
        stopHeartbeat()
        stopWatchdog()
        if (closed) return
        if (event.code === 4401 || event.code === 4403 || event.code === 4409) {
          options.log.warn("remote-ws closed permanently", {
            code: event.code,
            reason: event.reason,
          })
          reportError(`relay closed permanently (${closeText(event)})`)
          void withContext(() => options.onClose?.(event.code, event.reason))
          return
        }
        reportError(`relay disconnected (${closeText(event)}); reconnecting`)
        void withContext(() => options.onDisconnect?.())
        schedule()
      }

      ws.onerror = (event) => {
        if (closed) return
        const message =
          typeof (event as ErrorEvent).message === "string" && (event as ErrorEvent).message
            ? (event as ErrorEvent).message
            : "WebSocket error"
        options.log.error("remote-ws error", { error: message })
        reportError(`relay socket error: ${message}`)
      }
    }

    function schedule() {
      if (closed || timer) return
      const delayMs = Math.min(backoff, maxBackoff)
      const nextAttempt = attempt + 1
      timer = setTimeout(() => {
        timer = undefined
        void open()
      }, delayMs)
      options.log.info("remote-ws reconnect scheduled", {
        attempt: nextAttempt,
        delayMs,
        maxDelayMs: maxBackoff,
      })
      options.onReconnect?.({ attempt: nextAttempt, delayMs, maxDelayMs: maxBackoff })
      backoff = Math.min(delayMs * 2, maxBackoff)
    }

    function send(msg: RemoteProtocol.Outbound) {
      const raw = JSON.stringify(msg)
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(raw)
        return
      }
      buffer.push(raw)
      if (buffer.length > 200) buffer.shift()
    }

    function close() {
      closed = true
      queued = false
      stopHeartbeat()
      stopWatchdog()
      if (timer) clearTimeout(timer)
      timer = undefined
      if (ws) ws.close()
    }

    void open()

    return {
      connectionId,
      send,
      heartbeat,
      close,
      get connected() {
        return ws?.readyState === WebSocket.OPEN
      },
    }
  }
}
