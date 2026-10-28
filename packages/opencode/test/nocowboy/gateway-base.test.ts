import { describe, expect, test } from "bun:test"
import path from "node:path"
import { resolveGatewayBase } from "@/provider/models"

describe("nocowboy provider base URL", () => {
  test("an environment base wins", () => {
    expect(resolveGatewayBase("https://env.test/api/openrouter", "https://cfg.test")).toBe(
      "https://env.test/api/openrouter",
    )
  })

  test("a config-only gateway still registers the provider", () => {
    // Regression: the config key was misspelled `nocowboy` → `ncowboy`, so a
    // config-configured gateway produced no provider at all.
    expect(resolveGatewayBase("", "https://cfg.test")).toBe("https://cfg.test/api/openrouter")
    expect(resolveGatewayBase("", "https://cfg.test/")).toBe("https://cfg.test/api/openrouter")
  })

  test("no configuration means no provider, not a vendor host", () => {
    expect(resolveGatewayBase("", undefined)).toBe("")
    expect(resolveGatewayBase("", "   ")).toBe("")
  })

  test("the provider config key is spelled nocowboy", async () => {
    const source = await Bun.file(path.resolve(import.meta.dir, "../../src/provider/models.ts")).text()
    expect(source).toContain("cfg.provider?.nocowboy?.options")
    expect(source).not.toContain("cfg.provider?.ncowboy")
  })
})
