import { randomUUID } from "node:crypto"
import { Context, Fiber } from "effect"

/**
 * Identity and project of a UI request.
 *
 * The daemon is shared, but project work is not: a run belongs to the project
 * whose window can watch it. Presence is keyed by the project directory that
 * the SDK sends with every request; the per-process id names the window in
 * logs and on a goal (Goal.client) so a crash report can say which window
 * armed it. Neither value is a secret — the daemon already authenticates the
 * connection.
 */
export namespace ClientId {
  export const HEADER = "x-nocowboy-client"

  export const Ref = Context.Reference<string | undefined>("~nocowboy/ClientID", {
    defaultValue: () => undefined,
  })

  let processClient: string | undefined

  /** Stable id of this process; every request and event stream from it carries it. */
  export function instance(): string {
    processClient ??= randomUUID()
    return processClient
  }

  /**
   * Read the client id from request headers. Values are bounded because they
   * are persisted in goal files and logged.
   */
  export function fromHeaders(headers: Record<string, string | undefined> | Headers): string | undefined {
    const raw = headers instanceof Headers ? headers.get(HEADER) : (headers[HEADER] ?? headers["X-Nocowboy-Client"])
    const value = raw?.trim()
    if (!value) return undefined
    return value.slice(0, 128)
  }

  /**
   * The project (instance directory) a request belongs to. The SDK adds the
   * `x-kilo-directory` header to every request, including the global event
   * stream; the older `x-nocowboy-directory` stays supported.
   */
  export function projectFromHeaders(
    headers: Record<string, string | undefined> | Headers,
  ): string | undefined {
    const raw =
      headers instanceof Headers
        ? (headers.get("x-kilo-directory") ?? headers.get("x-nocowboy-directory"))
        : (headers["x-kilo-directory"] ?? headers["x-nocowboy-directory"] ?? headers["X-Kilo-Directory"])
    if (!raw) return undefined
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }

  /**
   * The project of a request. The SDK moves `x-kilo-directory` into the
   * `?directory=` query for GET requests (that is how the global event stream
   * carries it), so both places are checked — the query first would be enough,
   * the header keeps non-SDK clients working.
   */
  export function projectOf(request: {
    url: string
    headers: Record<string, string | undefined> | Headers
  }): string | undefined {
    const header = projectFromHeaders(request.headers)
    if (header) return header
    try {
      const value = new URL(request.url, "http://localhost").searchParams.get("directory")
      return value ?? undefined
    } catch {
      return undefined
    }
  }

  /**
   * The client id of the effect currently executing, or undefined outside a
   * client request (CLI, scheduler, tests). Mirrors `InstanceRef` capture.
   */
  export function capture(): string | undefined {
    const fiber = Fiber.getCurrent()
    return fiber ? Context.getReferenceUnsafe(fiber.context, Ref) : undefined
  }
}
