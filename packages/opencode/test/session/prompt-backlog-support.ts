import { Effect } from "effect"
import path from "path"
import { MessageV2 } from "../../src/session/message-v2"

// nocowboy_change: the toolbar import is a human decision. Mint and consume must
// happen in one realm — a token minted in the TUI thread was invisible to the
// server worker, so every click was refused (2026-11-15).
export const BACKLOG_PROOF = "\n## Проверка\n\n```bash\nbun test test/nocowboy/backlog-import.test.ts\n```\n"

export async function seedBacklog(dir: string) {
  await Bun.write(
    path.join(dir, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0", description: "one" }], features: [] }, null, 2) + "\n",
  )
  await Bun.write(path.join(dir, "docs", "backlog", "1.1.0", "idea.md"), "# Idea\n\nNotes.\n" + BACKLOG_PROOF)
}

export const localAnswerText = (parts: MessageV2.Part[]) =>
  parts.find((part): part is Extract<MessageV2.Part, { type: "text" }> => part.type === "text")?.text ?? ""

export const exists = (file: string) => Effect.promise(() => Bun.file(file).exists())
