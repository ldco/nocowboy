/**
 * Model identity helpers shared by the verifier contract and the audit policy.
 *
 * Independence and egress both need to answer "which vendor is this?" for a
 * `provider/model` string. An aggregator (openrouter, requesty, vercel, …)
 * resells another vendor's model, so the next path segment names the real
 * family; treating `openrouter/qwen/...` as vendor `openrouter` would let a
 * detector and its verifier pass as different while both run on Qwen.
 */

/** Providers that resell another vendor's model behind their own name. */
const AGGREGATOR_PROVIDERS = new Set(["openrouter", "requesty", "vercel", "litellm", "together", "fireworks", "groq"])

/** Normalize a `provider/model` string for equality checks. */
export function normalizeModel(model: string): string {
  return model.trim().toLowerCase()
}

/**
 * Model family/vendor. `provider/model` is the normal form; an aggregator
 * (`openrouter/qwen/qwen3.8-flash`) names the real vendor in the next segment.
 */
export function modelVendor(model: string): string {
  const parts = model
    .trim()
    .toLowerCase()
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)
  const provider = parts[0] ?? ""
  if (AGGREGATOR_PROVIDERS.has(provider) && parts.length >= 2) return parts[1] ?? ""
  return provider
}
