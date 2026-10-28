/**
 * Backwards-compatible entrypoint for the package's constants.
 *
 * There used to be two hand-maintained tables here: this file with empty
 * values (provider name "", empty PROMPTS/AI_SDK_PROVIDERS, lowercase
 * `x-organization-id` headers) and `./api/constants` with the real ones. Because
 * `index.ts` re-exported *this* file, `NOCOWBOY_API_URL` never reached the
 * provider registry and the config schemas were built from empty literal lists.
 *
 * Keep exactly one source of truth: everything comes from `./api/constants`.
 */
export * from "./api/constants"
