/**
 * The toast for a dispatched autopilot-family command.
 *
 * A deterministic local answer already explains what happened in the chat:
 * "already active in session X", "no roadmap", the import summary. A
 * "started"/"finished" toast over it is a false positive, and a refused import
 * must never be reported as done (2026-11-15). The rule lives here so the
 * component keeps only the dispatch.
 */
import type { LocalAnswer } from "@/nocowboy/roadmap/backlog-import-answer"
import { t } from "@tui/context/i18n"

export function dispatchToast(input: {
  answer: LocalAnswer
  text?: string
  success?: string
  command: string
}): { message: string; variant: "success" | "error" } {
  if (input.answer === "refused") return { message: input.text ?? "No run started", variant: "error" }
  if (input.answer === "done") {
    return { message: input.text ?? input.success ?? t("autopilot.backlogImported"), variant: "success" }
  }
  if (input.success) return { message: input.success, variant: "success" }
  const fallback =
    input.command === "roadmap"
      ? t("autopilot.runStarted")
      : input.command === "project-audit" || input.command === "audit"
        ? t("audit.runStarted")
        : input.command === "workspace.import-backlog"
          ? t("autopilot.backlogImported")
          : input.command === "commit-clean"
            ? t("autopilot.commitFinished")
            : t("autopilot.armed")
  return { message: fallback, variant: "success" }
}
