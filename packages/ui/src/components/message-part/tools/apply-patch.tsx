/**
 * The apply_patch tool: one file opens as a diff accordion, several open as a
 * list of per-file accordions.
 */

import { createMemo, Show } from "solid-js"
import { useFileComponent } from "../../../context/file"
import { useI18n } from "../../../context/i18n"
import { patchFiles } from "../../apply-patch-file"
import { BasicTool } from "../../basic-tool"
import { ToolRegistry } from "../registry"
import { ApplyPatchList } from "./apply-patch-list"
import { ApplyPatchSingle } from "./apply-patch-single"

ToolRegistry.register({
  name: "apply_patch",
  render(props) {
    const i18n = useI18n()
    const fileComponent = useFileComponent()
    const files = createMemo(() => patchFiles(props.metadata.files))
    const pending = createMemo(() => props.status === "pending" || props.status === "running")
    const single = createMemo(() => {
      const list = files()
      if (list.length !== 1) return
      return list[0]
    })
    const subtitle = createMemo(() => {
      const count = files().length
      if (count === 0) return ""
      return `${count} ${i18n.t(count > 1 ? "ui.common.file.other" : "ui.common.file.one")}`
    })

    return (
      <Show
        when={single()}
        fallback={
          <div data-component="apply-patch-tool">
            <BasicTool
              {...props}
              icon="code-lines"
              defer
              trigger={{
                title: i18n.t("ui.tool.patch"),
                subtitle: subtitle(),
              }}
            >
              <ApplyPatchList files={files} fileComponent={fileComponent} />
            </BasicTool>
          </div>
        }
      >
        <ApplyPatchSingle single={single} pending={pending} toolProps={props} fileComponent={fileComponent} />
      </Show>
    )
  },
})
