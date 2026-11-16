/**
 * The toolbar cancels an import it cannot approve — and says why.
 *
 * A token minted in the TUI thread never reached the server worker, so the
 * import was refused after the person had already confirmed it (2026-11-15).
 * The dispatch string is now built only from a token the server realm minted.
 * A refusal is an answer, not a silent cancel: the toolbar reports the reason
 * instead of leaving the button looking dead (2026-11-17).
 */
import { describe, expect, test } from "bun:test"
import { prepareBacklogImport } from "@/nocowboy/components/backlog-import-prepare"
import { parseBacklogImportRequest } from "@/nocowboy/roadmap/backlog-scope"

const DIR = { kind: "dir" as const, name: "1.8.6" }

describe("prepareBacklogImport", () => {
  test("builds the command from a server-minted token for the confirmed unit", async () => {
    const outcome = await prepareBacklogImport({ scope: DIR, mint: async () => "abc123" })

    expect("command" in outcome).toBe(true)
    const request = parseBacklogImportRequest("command" in outcome ? outcome.command : undefined)
    expect(request.scope).toEqual(DIR)
    expect(request.approval).toBe("abc123")
  })

  test("explains a missing mint channel instead of cancelling silently", async () => {
    const outcome = await prepareBacklogImport({ scope: DIR })

    expect("error" in outcome).toBe(true)
    expect("error" in outcome && outcome.error).toContain("approval channel")
  })

  test("explains a failed mint", async () => {
    const outcome = await prepareBacklogImport({
      scope: DIR,
      mint: async () => {
        throw new Error("backlog approval unavailable")
      },
    })

    expect("error" in outcome && outcome.error).toBe("backlog approval unavailable")
  })

  test("explains an empty token", async () => {
    const outcome = await prepareBacklogImport({ scope: DIR, mint: async () => "" })

    expect("error" in outcome && outcome.error).toContain("did not mint")
  })
})
