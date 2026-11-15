/**
 * The toolbar cancels an import it cannot approve.
 *
 * A token minted in the TUI thread never reached the server worker, so the
 * import was refused after the person had already confirmed it (2026-11-15).
 * The dispatch string is now built only from a token the server realm minted;
 * a missing channel or a failed mint cancels instead of importing everything.
 */
import { describe, expect, test } from "bun:test"
import { prepareBacklogImport } from "@/nocowboy/components/backlog-import-prepare"
import { parseBacklogImportRequest } from "@/nocowboy/roadmap/backlog-scope"

const DIR = { kind: "dir" as const, name: "1.8.6" }

describe("prepareBacklogImport", () => {
  test("builds the command from a server-minted token for the confirmed unit", async () => {
    const command = await prepareBacklogImport({ scope: DIR, mint: async () => "abc123" })

    expect(command).toBeDefined()
    const request = parseBacklogImportRequest(command!)
    expect(request.scope).toEqual(DIR)
    expect(request.approval).toBe("abc123")
  })

  test("cancels when no mint channel exists", async () => {
    expect(await prepareBacklogImport({ scope: DIR })).toBeUndefined()
  })

  test("cancels when the mint fails", async () => {
    const command = await prepareBacklogImport({
      scope: DIR,
      mint: async () => {
        throw new Error("backlog approval unavailable")
      },
    })

    expect(command).toBeUndefined()
  })
})
