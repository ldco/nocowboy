import { ProviderTransform } from "@/provider/transform"

/** A reasoning-capable model with per-test overrides, shared by the variants and
 * small-options suites. */
export const createMockModel = (overrides: Partial<any> = {}): any => ({
  id: "test/test-model",
  providerID: "test",
  api: {
    id: "test-model",
    url: "https://api.test.com",
    npm: "@ai-sdk/openai",
  },
  name: "Test Model",
  capabilities: {
    temperature: true,
    reasoning: true,
    attachment: true,
    toolcall: true,
    input: { text: true, audio: false, image: true, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
    interleaved: false,
  },
  cost: {
    input: 0.001,
    output: 0.002,
    cache: { read: 0.0001, write: 0.0002 },
  },
  limit: {
    context: 200_000,
    output: 64_000,
  },
  status: "active",
  options: {},
  headers: {},
  release_date: "2024-01-01",
  ...overrides,
})
