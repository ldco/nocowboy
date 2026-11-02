import { afterEach, describe, expect, test } from "bun:test"
import { createNocowboyClient } from "@nocowboy/sdk/v2"
import { Flag } from "@nocowboy/core/flag/flag"
import * as Log from "@nocowboy/core/util/log"
import { Server } from "../../src/server/server"
import { evaluateMemory, MemoryBudget } from "../../src/nocowboy/budget"
import { sampleRssMb } from "../../src/nocowboy/session-metrics"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

const auth = { username: "opencode", password: "rss-benchmark-secret" }
const original = {
  flagPassword: Flag.NOCOWBOY_SERVER_PASSWORD,
  flagUsername: Flag.NOCOWBOY_SERVER_USERNAME,
  envPassword: process.env.NOCOWBOY_SERVER_PASSWORD,
  envUsername: process.env.NOCOWBOY_SERVER_USERNAME,
}

/**
 * N sessions on one shared server. Default N=3 so CI proves the architecture;
 * the laptop target is 5-10 (`NOCOWBOY_MULTI_INSTANCE_SESSIONS=10`).
 *
 * Skipping is explicit only: set NOCOWBOY_MULTI_INSTANCE_RSS_SKIP=1. A silent
 * skip would turn a memory regression into a green run.
 */
const skip = process.env.NOCOWBOY_MULTI_INSTANCE_RSS_SKIP === "1"
const requested = Number(process.env.NOCOWBOY_MULTI_INSTANCE_SESSIONS ?? 3)
const sessions = Number.isFinite(requested) && requested > 0 ? Math.min(20, Math.max(3, Math.floor(requested))) : 3
const requestedBudget = Number(process.env.NOCOWBOY_MULTI_INSTANCE_RSS_BUDGET_MB)
const budgetMb =
  Number.isFinite(requestedBudget) && requestedBudget > 0 ? requestedBudget : MemoryBudget.defaultMaxRssMb()

function restore() {
  Flag.NOCOWBOY_SERVER_PASSWORD = original.flagPassword
  Flag.NOCOWBOY_SERVER_USERNAME = original.flagUsername
  if (original.envPassword === undefined) delete process.env.NOCOWBOY_SERVER_PASSWORD
  else process.env.NOCOWBOY_SERVER_PASSWORD = original.envPassword
  if (original.envUsername === undefined) delete process.env.NOCOWBOY_SERVER_USERNAME
  else process.env.NOCOWBOY_SERVER_USERNAME = original.envUsername
}

afterEach(async () => {
  restore()
  await disposeAllInstances()
  await resetDatabase()
})

async function startListener() {
  Flag.NOCOWBOY_SERVER_PASSWORD = auth.password
  Flag.NOCOWBOY_SERVER_USERNAME = auth.username
  process.env.NOCOWBOY_SERVER_PASSWORD = auth.password
  process.env.NOCOWBOY_SERVER_USERNAME = auth.username
  return Server.listen({
    hostname: "127.0.0.1",
    port: 0,
    memory: { max_rss_mb: budgetMb, warn_at_percent: 99 },
  })
}

function client(url: string, directory: string) {
  return createNocowboyClient({
    baseUrl: url,
    directory,
    headers: {
      authorization: `Basic ${btoa(`${auth.username}:${auth.password}`)}`,
      "x-nocowboy-directory": encodeURIComponent(directory),
    },
  })
}

describe.skipIf(skip)("multi-instance RSS", () => {
  test(
    `hosts ${sessions} project sessions in one process under ${budgetMb} MiB`,
    async () => {
      const fixtures: Awaited<ReturnType<typeof tmpdir>>[] = []
      const listener = await startListener()

      try {
        for (let index = 0; index < sessions; index += 1) {
          fixtures.push(await tmpdir({ git: true, config: { formatter: false, lsp: false } }))
        }

        const gc = (globalThis as { Bun?: { gc?: (force?: boolean) => void } }).Bun?.gc
        gc?.(true)
        const baselineMb = sampleRssMb()
        const samples: number[] = []
        const ids: string[] = []

        for (const fixture of fixtures) {
          const sdk = client(listener.url.toString(), fixture.path)
          const created = await sdk.session.create({ title: `session-${ids.length + 1}` })
          expect(created.response.status).toBe(200)
          expect(created.data?.id).toBeTruthy()
          ids.push(created.data!.id)
          gc?.(true)
          samples.push(sampleRssMb())
        }

        expect(new Set(ids).size).toBe(sessions)
        // One listener, one process: every session was created through it.
        expect(listener.port).toBeGreaterThan(0)

        const peakMb = Math.max(...samples)
        const evaluation = evaluateMemory(peakMb, { max_rss_mb: budgetMb, warn_at_percent: 80 })

        console.log(
          `MULTI_INSTANCE_RSS ${JSON.stringify({
            sessions,
            budgetMb,
            baselineMb,
            samples,
            peakMb,
            status: evaluation.status,
            pid: process.pid,
          })}`,
        )

        expect(evaluation.status).not.toBe("exceeded")
        expect(peakMb).toBeLessThanOrEqual(budgetMb)
      } finally {
        await listener.stop(true).catch(() => undefined)
        for (const fixture of fixtures) await fixture[Symbol.asyncDispose]()
      }
    },
    120_000,
  )
})
