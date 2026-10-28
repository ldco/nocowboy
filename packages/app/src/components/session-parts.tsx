import { For, Show } from "solid-js"
import type { PartView } from "../state/timeline"

function safeHref(url: string | undefined): string | undefined {
  return url && /^https?:\/\//i.test(url) ? url : undefined
}

function diffText(tool: PartView["tool"]): string | undefined {
  if (!tool?.metadata) return undefined
  const direct = tool.metadata.diff
  if (typeof direct === "string" && direct.trim()) return direct
  const fileDiff = tool.metadata.filediff
  if (fileDiff && typeof fileDiff === "object") {
    const patch = (fileDiff as Record<string, unknown>).patch
    if (typeof patch === "string" && patch.trim()) return patch
  }
  return undefined
}

export function Part(props: { part: PartView | undefined }) {
  return (
    <Show when={props.part}>
      {(part) => {
        const value = part()
        if (value.type === "text") {
          return <div class="part-text">{value.text}</div>
        }
        if (value.type === "reasoning") {
          return (
            <details class="part-reasoning">
              <summary>Thinking</summary>
              <div class="part-text">{value.text}</div>
            </details>
          )
        }
        if (value.type === "tool") {
          const diff = diffText(value.tool)
          return (
            <div class="tool-card" data-status={value.tool?.status}>
              <div class="tool-head">
                <code>{value.tool?.name}</code>
                <span class="tool-status">{value.tool?.status}</span>
              </div>
              <Show when={value.tool?.title}>
                <p class="tool-title">{value.tool?.title}</p>
              </Show>
              <Show when={value.tool?.input && Object.keys(value.tool.input).length > 0}>
                <details class="tool-detail">
                  <summary>Input</summary>
                  <pre>{JSON.stringify(value.tool?.input, null, 2)}</pre>
                </details>
              </Show>
              <Show when={diff}>
                <details class="tool-detail" open>
                  <summary>Diff</summary>
                  <pre class="diff">{diff}</pre>
                </details>
              </Show>
              <Show when={value.tool?.output}>
                <pre class="tool-output">{value.tool?.output}</pre>
              </Show>
              <Show when={value.tool?.error}>
                <pre class="tool-error">{value.tool?.error}</pre>
              </Show>
            </div>
          )
        }
        if (value.type === "patch") {
          return (
            <div class="diff-card">
              <p class="diff-title">Files changed</p>
              <ul>
                <For each={value.files ?? []}>{(file) => <li><code>{file}</code></li>}</For>
              </ul>
            </div>
          )
        }
        if (value.type === "file") {
          return (
            <p class="part-file">
              <Show when={safeHref(value.url)} fallback={value.filename ?? value.url ?? "file"}>
                <a href={safeHref(value.url)} target="_blank" rel="noreferrer">
                  {value.filename ?? value.url}
                </a>
              </Show>
            </p>
          )
        }
        return null
      }}
    </Show>
  )
}
