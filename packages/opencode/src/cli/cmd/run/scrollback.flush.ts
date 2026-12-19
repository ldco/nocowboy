import {
  CodeRenderable,
  MarkdownRenderable,
  TextRenderable,
  type ScrollbackSurface,
} from "@opentui/core"
import type { RunEntryBody, StreamCommit } from "./types"

export type ActiveBody = Exclude<RunEntryBody, { type: "none" | "structured" }>

export type ActiveEntry = {
  body: ActiveBody
  commit: StreamCommit
  surface: ScrollbackSurface
  renderable: TextRenderable | CodeRenderable | MarkdownRenderable
  content: string
  committedRows: number
  committedBlocks: number
  pendingSpacerRows: number
  rendered: boolean
}

function commitMarkdownBlocks(input: {
  surface: ScrollbackSurface
  renderable: MarkdownRenderable
  startBlock: number
  endBlockExclusive: number
  trailingNewline: boolean
  beforeCommit?: () => void
}) {
  if (input.endBlockExclusive <= input.startBlock) {
    return false
  }

  const first = input.renderable._blockStates[input.startBlock]
  const last = input.renderable._blockStates[input.endBlockExclusive - 1]
  if (!first || !last) {
    return false
  }

  const next = input.renderable._blockStates[input.endBlockExclusive]
  const start = first.renderable.y
  const end = next ? next.renderable.y : last.renderable.y + last.renderable.height

  input.beforeCommit?.()
  input.surface.commitRows(start, end, {
    trailingNewline: input.trailingNewline,
  })
  return true
}

type FlushInput = {
  active: ActiveEntry
  done: boolean
  trailingNewline: boolean
  flushSpacer: () => void
}

function flushText(input: FlushInput): boolean {
  const { active, done, trailingNewline } = input
  if (!(active.renderable instanceof TextRenderable)) {
    return false
  }

  const renderable = active.renderable
  renderable.content = active.content
  active.surface.render()
  const targetRows = done ? active.surface.height : Math.max(active.committedRows, active.surface.height - 1)
  if (targetRows <= active.committedRows) {
    return false
  }

  input.flushSpacer()
  active.surface.commitRows(active.committedRows, targetRows, {
    trailingNewline: done && targetRows === active.surface.height ? trailingNewline : false,
  })
  active.committedRows = targetRows
  active.rendered = true
  return true
}

async function flushCode(input: FlushInput): Promise<boolean> {
  const { active, done, trailingNewline } = input
  if (!(active.renderable instanceof CodeRenderable)) {
    return false
  }

  const renderable = active.renderable
  renderable.content = active.content
  renderable.streaming = !done
  await active.surface.settle()
  const targetRows = done ? active.surface.height : Math.max(active.committedRows, active.surface.height - 1)
  if (targetRows <= active.committedRows) {
    return false
  }

  input.flushSpacer()
  active.surface.commitRows(active.committedRows, targetRows, {
    trailingNewline: done && targetRows === active.surface.height ? trailingNewline : false,
  })
  active.committedRows = targetRows
  active.rendered = true
  return true
}

async function flushMarkdown(input: FlushInput): Promise<boolean> {
  const { active, done, trailingNewline } = input
  if (!(active.renderable instanceof MarkdownRenderable)) {
    return false
  }

  const renderable = active.renderable
  renderable.content = active.content
  renderable.streaming = !done
  await active.surface.settle()
  const targetBlockCount = done ? renderable._blockStates.length : renderable._stableBlockCount
  if (targetBlockCount <= active.committedBlocks) {
    return false
  }

  if (
    commitMarkdownBlocks({
      surface: active.surface,
      renderable,
      startBlock: active.committedBlocks,
      endBlockExclusive: targetBlockCount,
      trailingNewline: done && targetBlockCount === renderable._blockStates.length ? trailingNewline : false,
      beforeCommit: input.flushSpacer,
    })
  ) {
    active.committedBlocks = targetBlockCount
    active.rendered = true
    return true
  }

  return false
}

export async function flushActiveEntry(input: FlushInput): Promise<boolean> {
  if (input.active.body.type === "text") {
    return flushText(input)
  }

  if (input.active.body.type === "code") {
    return flushCode(input)
  }

  return flushMarkdown(input)
}
