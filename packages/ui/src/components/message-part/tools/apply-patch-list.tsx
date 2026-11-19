/**
 * Several files in one patch: each opens as its own diff accordion. Files the
 * patch adds or modifies start expanded; deletions start collapsed.
 */

import { createEffect, createSignal, For, Show } from "solid-js"
import type { useFileComponent } from "../../../context/file"
import { Accordion } from "../../accordion"
import type { patchFiles } from "../../apply-patch-file"
import { ApplyPatchItem } from "./apply-patch-item"

export function ApplyPatchList(props: {
  files: () => ReturnType<typeof patchFiles>
  fileComponent: ReturnType<typeof useFileComponent>
}) {
  const [expanded, setExpanded] = createSignal<string[]>([])
  let seeded = false

  createEffect(() => {
    const list = props.files()
    if (list.length === 0) return
    if (seeded) return
    seeded = true
    setExpanded(list.filter((f) => f.type !== "delete").map((f) => f.filePath))
  })

  return (
    <Show when={props.files().length > 0}>
      <Accordion
        multiple
        data-scope="apply-patch"
        style={{ "--sticky-accordion-offset": "calc(32px + var(--tool-content-gap))" }}
        value={expanded()}
        onChange={(value) => setExpanded(Array.isArray(value) ? value : value ? [value] : [])}
      >
        <For each={props.files()}>
          {(file) => (
            <ApplyPatchItem
              file={file}
              active={expanded().includes(file.filePath)}
              fileComponent={props.fileComponent}
            />
          )}
        </For>
      </Accordion>
    </Show>
  )
}
