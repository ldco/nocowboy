// The `fetch` every provider SDK gets: per-chunk SSE timeout, combined abort
// signals and the openai itemId strip that codex applies.

import { wrapSSE } from "../helpers"
import { buildTimeoutSignal } from "@/nocowboy/provider/provider"
import type { Model } from "../info"

/** Install the provider-aware `fetch` on `options` in place. */
export function installFetch(model: Model, options: Record<string, any>): void {
  const customFetch = options["fetch"]
  const chunkTimeout = options["chunkTimeout"]
  delete options["chunkTimeout"]

  options["fetch"] = async (input: any, init?: BunFetchRequestInit) => {
    const fetchFn = customFetch ?? fetch
    const opts = init ?? {}
    const chunkAbortCtl = typeof chunkTimeout === "number" && chunkTimeout > 0 ? new AbortController() : undefined
    const timeout = buildTimeoutSignal(options)
    const signals: AbortSignal[] = []

    if (opts.signal) signals.push(opts.signal)
    if (chunkAbortCtl) signals.push(chunkAbortCtl.signal)
    if (timeout.signal) signals.push(timeout.signal)

    const combined = signals.length === 0 ? null : signals.length === 1 ? signals[0] : AbortSignal.any(signals)
    if (combined) opts.signal = combined

    // Strip openai itemId metadata following what codex does
    stripOpenAIItemIDs(model, opts)

    try {
      const res = await fetchFn(input, {
        ...opts,
        // bun#16682: fetch accepts timeout: false at runtime and the DOM types now model it.
        timeout: false,
      })
      timeout.clear()
      if (!chunkAbortCtl) return res
      return wrapSSE(res, chunkTimeout, chunkAbortCtl)
    } catch (err) {
      timeout.clear()
      throw err
    }
  }
}

/** Remove the `id` the openai SDK attaches to input items when the store is off. */
function stripOpenAIItemIDs(model: Model, opts: Record<string, any>): void {
  if (model.api.npm !== "@ai-sdk/openai" && model.api.npm !== "@ai-sdk/azure") return
  if (!opts.body || opts.method !== "POST") return
  const body = JSON.parse(opts.body as string)
  const keepIds = body.store === true
  if (keepIds || !Array.isArray(body.input)) return
  for (const item of body.input) {
    if ("id" in item) {
      delete item.id
    }
  }
  opts.body = JSON.stringify(body)
}
