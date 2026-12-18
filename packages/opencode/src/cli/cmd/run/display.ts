/**
 * Human-facing run output helpers used by `cli/cmd/run.ts`: inline/block
 * sections for tool activity and error formatting. Kept in their own module so
 * the run command stays within the structure ratchet.
 */
import { UI } from "../../ui"
import { FormatError, FormatUnknownError } from "../../error"
import type { ToolPart } from "@nocowboy/sdk/v2"

export type Inline = {
  icon: string
  title: string
  description?: string
}

export function inline(info: Inline) {
  const suffix = info.description ? UI.Style.TEXT_DIM + ` ${info.description}` + UI.Style.TEXT_NORMAL : ""
  UI.println(UI.Style.TEXT_NORMAL + info.icon, UI.Style.TEXT_NORMAL + info.title + suffix)
}

export function block(info: Inline, output?: string) {
  UI.empty()
  inline(info)
  if (!output?.trim()) return
  UI.println(output)
  UI.empty()
}

export function formatRunError(error: unknown) {
  return FormatError(error) ?? FormatUnknownError(error)
}

/** Report a failed session command/prompt and mark the process exit code. */
export function reportRunError(error: unknown, emit: (type: string, data: Record<string, unknown>) => boolean) {
  if (!emit("error", { error })) UI.error(formatRunError(error))
  process.exitCode = 1
}

export async function tool(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./tool")
    const next = toolInlineInfo(part)
    if (next.mode === "block") {
      block(next, next.body)
      return
    }

    inline(next)
  } catch {
    inline({
      icon: "\u2699",
      title: part.tool,
    })
  }
}

export async function toolError(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./tool")
    const next = toolInlineInfo(part)
    inline({
      icon: "✗",
      title: `${next.title} failed`,
      ...(next.description && { description: next.description }),
    })
    return
  } catch {
    inline({
      icon: "✗",
      title: `${part.tool} failed`,
    })
  }
}
