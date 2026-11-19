/**
 * One file in a patch: the filename trigger with its change badge and the diff
 * accordion below.
 */

import { Show, Switch, Match } from "solid-js"
import { Dynamic } from "solid-js/web"
import { getFilename } from "@nocowboy/core/util/path"
import type { useFileComponent } from "../../../context/file"
import { useI18n } from "../../../context/i18n"
import { DiffChanges } from "../../diff-changes"
import { TextShimmer } from "../../text-shimmer"
import type { patchFiles } from "../../apply-patch-file"
import { BasicTool } from "../../basic-tool"
import { ToolFileAccordion } from "../part-tool"
import { getDirectory } from "../util"
import type { ToolProps } from "../types"

export function ApplyPatchSingle(props: {
  single: () => ReturnType<typeof patchFiles>[number] | undefined
  pending: () => boolean
  toolProps: ToolProps
  fileComponent: ReturnType<typeof useFileComponent>
}) {
  const i18n = useI18n()
  const single = () => props.single()!

  return (
    <div data-component="apply-patch-tool">
      <BasicTool
        {...props.toolProps}
        icon="code-lines"
        defer
        trigger={
          <div data-component="edit-trigger">
            <div data-slot="message-part-title-area">
              <div data-slot="message-part-title">
                <span data-slot="message-part-title-text">
                  <TextShimmer text={i18n.t("ui.tool.patch")} active={props.pending()} />
                </span>
                <Show when={!props.pending()}>
                  <span data-slot="message-part-title-filename">{getFilename(single().relativePath)}</span>
                </Show>
              </div>
              <Show when={!props.pending() && single().relativePath.includes("/")}>
                <div data-slot="message-part-path">
                  <span data-slot="message-part-directory">{getDirectory(single().relativePath)}</span>
                </div>
              </Show>
            </div>
            <div data-slot="message-part-actions">
              <Show when={!props.pending()}>
                <DiffChanges changes={{ additions: single().additions, deletions: single().deletions }} />
              </Show>
            </div>
          </div>
        }
      >
        <ToolFileAccordion
          path={single().relativePath}
          actions={
            <Switch>
              <Match when={single().type === "add"}>
                <span data-slot="apply-patch-change" data-type="added">
                  {i18n.t("ui.patch.action.created")}
                </span>
              </Match>
              <Match when={single().type === "delete"}>
                <span data-slot="apply-patch-change" data-type="removed">
                  {i18n.t("ui.patch.action.deleted")}
                </span>
              </Match>
              <Match when={single().type === "move"}>
                <span data-slot="apply-patch-change" data-type="modified">
                  {i18n.t("ui.patch.action.moved")}
                </span>
              </Match>
              <Match when={true}>
                <DiffChanges changes={{ additions: single().additions, deletions: single().deletions }} />
              </Match>
            </Switch>
          }
        >
          <div data-component="apply-patch-file-diff">
            <Dynamic component={props.fileComponent} mode="diff" fileDiff={single().view.fileDiff} />
          </div>
        </ToolFileAccordion>
      </BasicTool>
    </div>
  )
}
