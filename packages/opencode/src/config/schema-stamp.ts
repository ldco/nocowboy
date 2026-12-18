import { applyEdits, modify } from "jsonc-parser"

const SCHEMA_URL = "https://nocowboy.dev/config.json"

/**
 * Insert `$schema` at the top of the ORIGINAL (un-expanded) config text so
 * comment-first JSONC stays intact and a config already carrying a schema is
 * never rewritten on every load. Returns undefined when nothing changed.
 */
export function addConfigSchema(original: string): string | undefined {
  const edits = modify(original, ["$schema"], SCHEMA_URL, {
    formattingOptions: { insertSpaces: true, tabSize: 2 },
    getInsertionIndex: () => 0,
  })
  const updated = applyEdits(original, edits)
  return updated === original ? undefined : updated
}
