// Retry policy for downstream HTTP calls.
export const retryPolicy = {
  maxRetries: 4,
  baseDelayMs: 250,
  factor: 2,
}
