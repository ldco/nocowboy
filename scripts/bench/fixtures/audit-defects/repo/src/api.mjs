import { config } from "./config.mjs"

// Parse a request body.
export async function handle(body) {
  try {
    return JSON.parse(body)
  } catch {
    // ignore malformed payloads
  }
}
