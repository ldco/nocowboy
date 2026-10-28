import { describe, expect, test } from "bun:test"
import { resolveEndpoint } from "@/nocowboy/session-export/worker/endpoint"

describe("session export endpoint", () => {
  test("is inert when nothing is configured", () => {
    expect(resolveEndpoint({})).toBeUndefined()
    expect(resolveEndpoint({ endpoint: "", env: "  " })).toBeUndefined()
  })

  test("never falls back to a foreign host", () => {
    // The exporter must not ship a default ingest host: an empty configuration
    // means "do not upload", not "upload to the vendor's server".
    expect(resolveEndpoint({ endpoint: undefined, env: undefined })).toBeUndefined()
  })

  test("accepts an explicit https endpoint", () => {
    const endpoint = "https://ingest.example.test/v1/session-export/batch"
    expect(resolveEndpoint({ endpoint })).toBe(endpoint)
    expect(resolveEndpoint({ env: endpoint })).toBe(endpoint)
  })

  test("rejects plaintext endpoints without the development override", () => {
    expect(resolveEndpoint({ endpoint: "http://example.test/ingest" })).toBeUndefined()
    expect(resolveEndpoint({ endpoint: "not a url" })).toBeUndefined()
  })

  test("allows plaintext custom endpoints with the explicit development override", () => {
    expect(resolveEndpoint({ endpoint: "http://127.0.0.1:8787/batch", allowCustom: true })).toBe(
      "http://127.0.0.1:8787/batch",
    )
  })

  test("an explicit endpoint wins over the environment", () => {
    expect(resolveEndpoint({ endpoint: "https://a.test/batch", env: "https://b.test/batch" })).toBe(
      "https://a.test/batch",
    )
  })
})
