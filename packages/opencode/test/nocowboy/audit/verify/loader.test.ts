import { expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { runVerify } from "../../../../src/cli/cmd/audit"
import { tmpdir } from "../../../fixture/fixture"
import { createFinding } from "../../../../src/nocowboy/audit/finding"

test("loads audit.verify from the project config", async () => {
  await using tmp = await tmpdir({
    git: true,
    config: { audit: { verify: { model: "acme/project-model", allow_repro: false, repro_timeout_ms: 777 } } },
  })
  const finding = createFinding({
    language: "typescript",
    ruleId: "quality-ratchet/as-any",
    ruleVersion: "1.0.0",
    severity: "warning",
    confidence: "confirmed",
    detector: "semantic",
    path: "src/foo.ts",
    line: 10,
    evidence: ["claim"],
    repro: "bun test",
    message: "fabricated finding",
    symbol: "Foo.bar",
  })
  mkdirSync(join(tmp.path, "inputs"))
  writeFileSync(join(tmp.path, "inputs/findings.json"), JSON.stringify([finding]))
  writeFileSync(
    join(tmp.path, "inputs/attestations.json"),
    JSON.stringify({
      verifier: { agent: "reviewer" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [
        {
          findingId: finding.id,
          verdict: "rejected",
          evidence: ["no match"],
          reason: "fabricated",
          witness: "reviewer",
          at: "2026-11-06T20:00:00.000Z",
        },
      ],
    }),
  )
  const out: string[] = []
  const code = await runVerify(
    {
      input: join(tmp.path, "inputs/findings.json"),
      attestations: join(tmp.path, "inputs/attestations.json"),
      json: true,
    },
    { out: (text) => out.push(text), err: (text) => out.push(text) },
    { cwd: tmp.path },
  )
  expect(code).toBe(0)
  const payload = JSON.parse(out.join("")) as { rejected: Array<{ verdict: { verifier: { model: string } } }> }
  expect(payload.rejected[0]!.verdict.verifier.model).toBe("acme/project-model")
}, 60_000)
