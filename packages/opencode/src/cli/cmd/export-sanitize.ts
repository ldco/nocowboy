import { MessageV2 } from "../../session/message-v2"

export function redact(kind: string, id: string, value: string) {
  return value.trim() ? `[redacted:${kind}:${id}]` : value
}

function data(kind: string, id: string, value: Record<string, unknown> | undefined) {
  if (!value) return value
  return Object.keys(value).length ? { redacted: `${kind}:${id}` } : value
}

function span(id: string, value: { value: string; start: number; end: number }) {
  return {
    ...value,
    value: redact("file-text", id, value.value),
  }
}

export function diff(
  kind: string,
  diffs: { file?: string; patch?: string; additions: number; deletions: number }[] | undefined,
) {
  return diffs?.map((item, i) => ({
    ...item,
    file: item.file === undefined ? undefined : redact(`${kind}-file`, String(i), item.file),
    patch: item.patch === undefined ? undefined : redact(`${kind}-patch`, String(i), item.patch),
  }))
}

function source(part: MessageV2.FilePart) {
  if (!part.source) return part.source
  if (part.source.type === "symbol") {
    return {
      ...part.source,
      path: redact("file-path", part.id, part.source.path),
      name: redact("file-symbol", part.id, part.source.name),
      text: span(part.id, part.source.text),
    }
  }
  if (part.source.type === "resource") {
    return {
      ...part.source,
      clientName: redact("file-client", part.id, part.source.clientName),
      uri: redact("file-uri", part.id, part.source.uri),
      text: span(part.id, part.source.text),
    }
  }
  return {
    ...part.source,
    path: redact("file-path", part.id, part.source.path),
    text: span(part.id, part.source.text),
  }
}

function filepart(part: MessageV2.FilePart): MessageV2.FilePart {
  return {
    ...part,
    url: redact("file-url", part.id, part.url),
    filename: part.filename === undefined ? undefined : redact("file-name", part.id, part.filename),
    source: source(part),
  }
}

function textPart(part: MessageV2.TextPart | MessageV2.ReasoningPart): MessageV2.Part {
  return {
    ...part,
    text: redact(part.type, part.id, part.text),
    metadata: data(`${part.type}-metadata`, part.id, part.metadata),
  }
}

function subtaskPart(part: MessageV2.SubtaskPart): MessageV2.Part {
  return {
    ...part,
    prompt: redact("subtask-prompt", part.id, part.prompt),
    description: redact("subtask-description", part.id, part.description),
    command: part.command === undefined ? undefined : redact("subtask-command", part.id, part.command),
  }
}

type ToolPart = Extract<MessageV2.Part, { type: "tool" }>

function toolInput(part: ToolPart) {
  return data("tool-input", part.id, part.state.input) ?? part.state.input
}

function toolState(part: ToolPart): ToolPart["state"] {
  const state = part.state
  switch (state.status) {
    case "pending":
      return { ...state, input: toolInput(part), raw: redact("tool-raw", part.id, state.raw) }
    case "running":
      return {
        ...state,
        input: toolInput(part),
        title: state.title === undefined ? undefined : redact("tool-title", part.id, state.title),
        metadata: data("tool-state-metadata", part.id, state.metadata),
      }
    case "completed":
      return {
        ...state,
        input: toolInput(part),
        output: redact("tool-output", part.id, state.output),
        title: redact("tool-title", part.id, state.title),
        metadata: data("tool-state-metadata", part.id, state.metadata) ?? state.metadata,
        attachments: state.attachments?.map(filepart),
      }
    default:
      return { ...state, input: toolInput(part), metadata: data("tool-state-metadata", part.id, state.metadata) }
  }
}

function toolPart(part: ToolPart): MessageV2.Part {
  return {
    ...part,
    metadata: data("tool-metadata", part.id, part.metadata),
    state: toolState(part),
  }
}

function patchPart(part: MessageV2.PatchPart): MessageV2.Part {
  return {
    ...part,
    hash: redact("patch", part.id, part.hash),
    files: part.files.map((item: string, i: number) => redact("patch-file", `${part.id}-${i}`, item)),
  }
}

function snapshotPart(part: MessageV2.SnapshotPart): MessageV2.Part {
  return { ...part, snapshot: redact("snapshot", part.id, part.snapshot) }
}

function stepPart(part: MessageV2.StepStartPart | MessageV2.StepFinishPart): MessageV2.Part {
  return {
    ...part,
    snapshot: part.snapshot === undefined ? undefined : redact("snapshot", part.id, part.snapshot),
  }
}

function agentPart(part: MessageV2.AgentPart): MessageV2.Part {
  return {
    ...part,
    source: !part.source
      ? part.source
      : { ...part.source, value: redact("agent-source", part.id, part.source.value) },
  }
}

export function part(part: MessageV2.Part): MessageV2.Part {
  switch (part.type) {
    case "text":
    case "reasoning":
      return textPart(part)
    case "file":
      return filepart(part)
    case "subtask":
      return subtaskPart(part)
    case "tool":
      return toolPart(part)
    case "patch":
      return patchPart(part)
    case "snapshot":
      return snapshotPart(part)
    case "step-start":
    case "step-finish":
      return stepPart(part)
    case "agent":
      return agentPart(part)
    default:
      return part
  }
}

