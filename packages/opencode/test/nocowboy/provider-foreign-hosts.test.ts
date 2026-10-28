import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Glob } from "bun"
import { stripForeignProviders } from "@/provider/models"

const ROOT = path.resolve(import.meta.dir, "../../../..")

/**
 * The models.dev snapshot still ships a `kilo` provider pointing at the vendor
 * gateway. It is dropped at the registry boundary; this test pins that the
 * filter exists and that no runtime source carries a foreign Kilo host, so a
 * future merge cannot quietly reintroduce a data path we do not operate.
 */
const HOSTS = /(?:kiloapps\.io|api\.kilo\.ai|kilosessions\.ai)/

describe("foreign provider hosts", () => {
  test("the registry filter drops kilo and the snapshot nocowboy entry", () => {
    const providers: Record<string, unknown> = {
      kilo: { api: "https://api.kilo.ai/api/gateway" },
      nocowboy: { api: "https://api.kilo.ai/api/gateway" },
      openrouter: { api: "https://openrouter.ai/api" },
    }

    expect(stripForeignProviders(providers)).toEqual({
      openrouter: { api: "https://openrouter.ai/api" },
    })
  })

  test("no runtime source file references a Kilo host", async () => {
    const roots = [
      "packages/opencode/src",
      "packages/core/src",
      "packages/nocowboy-gateway/src",
      "packages/nocowboy-indexing/src",
    ]
    const offenders: string[] = []
    for (const root of roots) {
      const glob = new Glob("**/*.{ts,tsx}")
      for await (const file of glob.scan({ cwd: path.join(ROOT, root) })) {
        const text = await Bun.file(path.join(ROOT, root, file)).text()
        if (HOSTS.test(text)) offenders.push(path.join(root, file))
      }
    }
    expect(offenders).toEqual([])
  })
})
