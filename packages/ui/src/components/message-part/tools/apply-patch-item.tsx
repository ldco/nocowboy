/**
 * One collapsible file row of a multi-file patch. A file starts expanded when
 * the patch adds or modifies it, and collapsed when the patch deletes it.
 */

import { createEffect, createSignal, Show, Switch, Match } from "solid-js"
import { Dynamic } from "solid-js/web"
import { getFilename } from "@nocowboy/core/util/path"
import type { useFileComponent } from "../../../context/file"
import { useI18n } from "../../../context/i18n"
import { Accordion } from "../../accordion"
import { StickyAccordionHeader } from "../../sticky-accordion-header"
import { FileIcon } from "../../file-icon"
import { Icon } from "../../icon"
import { DiffChanges } from "../../diff-changes"
import type { patchFiles } from "../../apply-patch-file"
import { getDirectory } from "../util"

export function ApplyPatchItem(props: {
  file: ReturnType<typeof patchFiles>[number]
  active: boolean
  fileComponent: ReturnType<typeof useFileComponent>
}) {
  const i18n = useI18n()
  const [visible, setVisible] = createSignal(false)

  createEffect(() => {
    if (!props.active) {
      setVisible(false)
      return
    }

    requestAnimationFrame(() => {
      if (!props.active) return
      setVisible(true)
    })
  })

  return (
    <Accordion.Item value={props.file.filePath} data-type={props.file.type}>
      <StickyAccordionHeader>
        <Accordion.Trigger>
          <div data-slot="apply-patch-trigger-content">
            <div data-slot="apply-patch-file-info">
              <FileIcon node={{ path: props.file.relativePath, type: "file" }} />
              <div data-slot="apply-patch-file-name-container">
                <Show when={props.file.relativePath.includes("/")}>
                  <span data-slot="apply-patch-directory">{`\u2066${getDirectory(props.file.relativePath)}\u2069`}</span>
                </Show>
                <span data-slot="apply-patch-filename">{getFilename(props.file.relativePath)}</span>
              </div>
            </div>
            <div data-slot="apply-patch-trigger-actions">
              <Switch>
                <Match when={props.file.type === "add"}>
                  <span data-slot="apply-patch-change" data-type="added">
                    {i18n.t("ui.patch.action.created")}
                  </span>
                </Match>
                <Match when={props.file.type === "delete"}>
                  <span data-slot="apply-patch-change" data-type="removed">
                    {i18n.t("ui.patch.action.deleted")}
                  </span>
                </Match>
                <Match when={props.file.type === "move"}>
                  <span data-slot="apply-patch-change" data-type="modified">
                    {i18n.t("ui.patch.action.moved")}
                  </span>
                </Match>
                <Match when={true}>
                  <DiffChanges changes={{ additions: props.file.additions, deletions: props.file.deletions }} />
                </Match>
              </Switch>
              <Icon name="chevron-grabber-vertical" size="small" />
            </div>
          </div>
        </Accordion.Trigger>
      </StickyAccordionHeader>
      <Accordion.Content>
        <Show when={visible()}>
          <div data-component="apply-patch-file-diff">
            <Dynamic
              component={props.fileComponent}
              mode="diff"
              fileDiff={props.file.view.fileDiff}
              hunkSeparators={props.file.view.fileDiff.isPartial ? "simple" : "line-info-basic"}
            />
          </div>
        </Show>
      </Accordion.Content>
    </Accordion.Item>
  )
}
