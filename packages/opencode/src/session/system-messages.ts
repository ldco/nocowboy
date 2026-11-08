/**
 * System-message assembly for provider caching.
 *
 * Providers with explicit prompt caching (Anthropic et al.) cache a *prefix*
 * that ends at a cache breakpoint. `applyCaching` in provider/transform.ts puts
 * the breakpoint on the first two system messages. Everything before that
 * breakpoint must therefore be stable, otherwise every change to the dynamic
 * environment block (date, git state, repomap, memory, handoff) invalidates the
 * cache for the whole prefix.
 *
 * The stable blocks — soul, provider prompt, instructions, skills, identity and
 * role anchors — are collapsed into the first two messages. The dynamic
 * environment block becomes a trailing system message that sits *after* the
 * breakpoint and is never cached.
 */

/**
 * Collapse `system` into at most three messages:
 *   [0] stable header, [1] stable anchors, [2] dynamic tail (uncached).
 *
 * Returns the input untouched when the header changed, which means a plugin
 * transformed the prompt and the caller cannot guarantee the stable prefix.
 */
export function collapseSystemForCaching(system: string[], header: string): string[] {
  if (system.length <= 2 || system[0] !== header) return system
  const anchors = system[1] ?? ""
  const dynamic = system
    .slice(2)
    .filter((part) => part.length > 0)
    .join("\n")
  const next = [header, anchors]
  if (dynamic) next.push(dynamic)
  return next
}

export * as SystemMessages from "./system-messages"
