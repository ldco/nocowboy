/**
 * Defaults the policy shares with the semantic pass and the verifier.
 *
 * These are agent *names*, not models: the model itself is resolved by the
 * model authority from `nocowboy.json`. Keeping the names in one dependency-free
 * module prevents the semantic pass, the verifier and the policy from drifting
 * on which agent backs a role.
 */

/** Agent whose model backs a semantic detector when no domain names one. */
export const DEFAULT_AUDIT_DETECTOR_AGENT = "reviewer"

/** Agent whose model backs an independent verifier when `audit.verify.agent` is unset. */
export const DEFAULT_AUDIT_VERIFIER_AGENT = "reviewer"

/**
 * Domains whose specialist must be able to read images. Visual audit without
 * vision is a silent quality failure, so the resolver refuses a text-only model
 * here instead of running a blind pass.
 */
export const VISION_DOMAINS: readonly string[] = ["ui-ux", "design"]

/** Default wall-clock bound for one semantic call. */
export const DEFAULT_SEMANTIC_TIMEOUT_MS = 180_000

/** Default number of retries for one semantic call. */
export const DEFAULT_SEMANTIC_RETRIES = 1
