/**
 * How the toolbar reports a deterministic answer to the backlog import.
 *
 * workspace.import-backlog answers in the chat instead of starting a model
 * turn. A success ("Backlog import: added N …"), a refusal before anything was
 * read (no human approval, trunk lease held) and a failure after the approval
 * all used to reach the human as a success toast: the client only treated an
 * agent named "autopilot" as local, while this command answers as "auto"
 * (2026-11-15). The classification lives here so the rule is one testable
 * function instead of a string comparison scattered in the UI.
 */
import { BACKLOG_IMPORT_REJECTION } from "./backlog-import-guard"

export type LocalAnswer = "none" | "refused" | "done"

/** Prefixes a failed import answer starts with, alongside the refusal marker. */
const IMPORT_FAILURE_PREFIXES = ["Backlog import failed"]

/**
 * Classify an answer the server produced deterministically (not a model turn).
 *
 * workspace.import-backlog: success is the only "done"; a refusal or a failed
 * import is an error. Every other command keeps the established rule: a local
 * autopilot answer explains why a run did not start, so it is reported as an
 * error.
 */
export function classifyLocalAnswer(input: {
  command: string | undefined
  agent: string | undefined
  text: string | undefined
}): LocalAnswer {
  if (input.command === "workspace.import-backlog") {
    if (input.agent !== "auto" && input.agent !== "autopilot") return "none"
    const text = input.text ?? ""
    const failed =
      text.startsWith(BACKLOG_IMPORT_REJECTION) || IMPORT_FAILURE_PREFIXES.some((prefix) => text.startsWith(prefix))
    return failed ? "refused" : "done"
  }
  return input.agent === "autopilot" ? "refused" : "none"
}
