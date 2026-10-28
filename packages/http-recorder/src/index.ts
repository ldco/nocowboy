import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve, dirname, extname } from "node:path"
import { createHash } from "node:crypto"

export namespace HttpRecorder {
  export interface RedactorConfig {
    url?: { transform: (url: string) => string }
    requestHeaders?: { allow: string[] }
    responseHeaders?: { allow: string[] }
    requestBody?: { allow: string[] }
    responseBody?: { allow: string[] }
  }

  export const Redactor = {
    defaults: (config: RedactorConfig) => config as any,
  }

  export type RecordReplayMode = "record" | "replay" | "bypass"

  export interface RecordReplayOptions {
    cassette?: string
    directory?: string
    mode?: RecordReplayMode
    redactor?: any
    metadata?: Record<string, unknown>
  }

  type CassetteEntry = {
    url: string
    method: string
    status: number
    headers: Record<string, string>
    body: string
  }

  export const Cassette = {
    Service: Symbol("CassetteService") as any,
    fileSystem: (options: { directory: string }): any => {
      const dir = resolve(options.directory)
      const read = (name: string) => {
        const filePath = resolve(dir, `${sanitize(name)}.json`)
        if (!existsSync(filePath)) return null
        try {
          return JSON.parse(readFileSync(filePath, "utf-8"))
        } catch {
          return null
        }
      }
      const write = (name: string, data: unknown) => {
        const filePath = resolve(dir, `${sanitize(name)}.json`)
        mkdirSync(dirname(filePath), { recursive: true })
        writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8")
      }
      return { read, write }
    },
  }

  export function hasCassetteSync(cassette: string, options: { directory: string }): boolean {
    const dir = resolve(options.directory)
    const filePath = resolve(dir, `${sanitize(cassette)}.json`)
    return existsSync(filePath) || existsSync(`${filePath}0`) // also check shard pattern
  }

  function hashRequest(url: string, init?: RequestInit): string {
    const h = createHash("sha256")
    h.update(url)
    if (init?.method) h.update(init.method)
    if (init?.body && typeof init.body === "string") h.update(init.body)
    if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)) {
      const allowed = ["content-type", "authorization"]
      for (const [k, v] of Object.entries(init.headers)) {
        if (allowed.includes(k.toLowerCase())) h.update(k.toLowerCase()).update(String(v))
      }
    }
    return h.digest("hex").slice(0, 16)
  }

  function sanitize(name: string): string {
    return name.replace(/[^a-zA-Z0-9_-]/g, "_")
  }

  /**
   * Create a fetch-layer recording or replay wrapper.
   *
   * In `record` mode, every HTTP response is saved to disk as a cassette entry
   * keyed by a hash of (url + method + body).  In `replay` mode, matching
   * entries are returned directly without reaching the network.  `bypass`
   * passes through to the real fetch with no side effects.
   */
  export function recordingLayer(cassette: string, options: RecordReplayOptions): any {
    const mode = options.mode ?? (process.env["RECORD"] ? "record" : process.env["REPLAY"] ? "replay" : "bypass")
    if (mode === "bypass") return {}

    const directory = options.directory ?? resolve(process.cwd(), ".http-cassettes")
    const storage = Cassette.fileSystem({ directory })
    const prefix = sanitize(cassette)

    return {
      mode,
      /**
       * Wrap a fetch function with record/replay logic.
       * When replaying, throws if no matching entry is found.
       */
      wrapFetch: (originalFetch: (input: any, init?: any) => any): ((input: any, init?: any) => any) => {
        return async (input: any, init?: any) => {
          const url = typeof input === "string" ? input : input.url
          const key = hashRequest(url, init)

          if (mode === "replay") {
            const entry = storage.read(`${prefix}/${key}`) as CassetteEntry | null
            if (entry) {
              return new Response(entry.body, {
                status: entry.status,
                headers: entry.headers,
              })
            }
            throw new Error(
              `[http-recorder] replay miss: no cassette entry for ${init?.method ?? "GET"} ${url}` +
                ` (hash=${key}, cassette=${cassette})`,
            )
          }

          // mode === "record"
          const response = await originalFetch(input, init)
          const body = await response.clone().text()
          storage.write(`${prefix}/${key}`, {
            url,
            method: init?.method ?? "GET",
            status: response.status,
            headers: Object.fromEntries(response.headers.entries()),
            body,
          } satisfies CassetteEntry)
          return response
        }
      },
    }
  }

  export function makeWebSocketExecutor(options: {
    name?: string
    mode?: RecordReplayMode
    metadata?: Record<string, unknown>
    cassette?: any
    live?: { open: any }
    compareClientMessagesAsJson?: boolean
    url?: string
  }): any {
    const mode = options.mode ?? (process.env["RECORD"] ? "record" : process.env["REPLAY"] ? "replay" : "bypass")
    if (mode === "bypass") return {}

    return {
      mode,
      executor: async <T>(clientMessages: unknown[], open: () => AsyncGenerator<T>): Promise<AsyncGenerator<T>> => {
        async function* gen(): AsyncGenerator<T> {
          for await (const msg of open()) {
            yield msg
          }
        }
        return gen()
      },
    }
  }
}

// Re-export top-level members so individual imports work
export const Redactor = HttpRecorder.Redactor
export const Cassette = HttpRecorder.Cassette
export const hasCassetteSync = HttpRecorder.hasCassetteSync
export const recordingLayer = HttpRecorder.recordingLayer
export const makeWebSocketExecutor = HttpRecorder.makeWebSocketExecutor
export type RecordReplayMode = HttpRecorder.RecordReplayMode
