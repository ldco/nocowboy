// The user switches agents mid-session with Tab. The model sees text only, so a
// freshly switched agent used to answer in the previous role's voice and sign
// itself with the wrong name (2026-11-12). The turn now names the role that runs
// and who wrote the message above, and every prompt asks for a `#agent:` line.

import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { agentSwitchNotice } from "../../src/session/identity"

describe("agentSwitchNotice", () => {
  test("names the current role and the previous author when the agent changed", () => {
    const notice = agentSwitchNotice({ agent: "worker", previous: "auto" })
    expect(notice).toContain("<identity_switch>")
    expect(notice).toContain("runs as the `worker` agent")
    expect(notice).toContain("written by `auto`")
    expect(notice).toContain("#agent: worker")
    expect(notice).toContain("not your voice")
  })

  test("stays silent when the same agent continues its own turn", () => {
    expect(agentSwitchNotice({ agent: "worker", previous: "worker" })).toBeUndefined()
  })

  test("stays silent with no previous author", () => {
    expect(agentSwitchNotice({ agent: "worker" })).toBeUndefined()
  })
})

describe("agent prompts carry their signature", () => {
  const dir = path.join(import.meta.dir, "../../src/agent/prompt")
  const roles = ["auto", "worker", "reviewer", "architect", "planner", "nocowboy"]

  test("every prompt asks for its own `#agent:` line in en and ru", () => {
    for (const role of roles) {
      for (const file of [`${role}.txt`, `${role}.ru.txt`]) {
        const text = readFileSync(path.join(dir, file), "utf-8")
        expect(text).toContain(`#agent: ${role}`)
        expect(text).toMatch(/^## (Identify yourself on every reply|Представляйся в каждом ответе)/)
      }
    }
  })

  test("no prompt signs a different role", () => {
    for (const role of roles) {
      const text = readFileSync(path.join(dir, `${role}.txt`), "utf-8")
      for (const other of roles.filter((candidate) => candidate !== role)) {
        expect(text).not.toContain(`Begin EVERY reply with \`#agent: ${other}\``)
      }
    }
  })
})
