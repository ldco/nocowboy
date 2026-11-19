/**
 * The edit tool: a unified diff of the file the agent changed.
 */

import { createMemo, Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { getFilename } from "@nocowboy/core/util/path"
import { useFileComponent } from "../../../context/file"
import { DiffChanges } from "../../diff-changes"
import { normalize } from "../../session-diff"
import { BasicTool } from "../../basic-tool"
import { ToolFileAccordion } from "../part-tool"
import { ToolRegistry } from "../registry"
import { getDirectory } from "../util"
import { DiagnosticsDisplay, getDiagnostics } from "./diagnostics"
import { EditTrigger } from "./edit-trigger"

ToolRegistry.register({
  name: "edit",
  render(props) {
    const fileComponent = useFileComponent()
    const diagnostics = createMemo(() => getDiagnostics(props.metadata.diagnostics, props.input.filePath))
    const path = createMemo(() => props.metadata?.filediff?.file || props.input.filePath || "")
    const filename = () => getFilename(props.input.filePath ?? "")
    const pending = () => props.status === "pending" || props.status === "running"

    const fileCompProps = createMemo(() => {
      try {
        if (props.metadata?.filediff) {
          const diff = normalize({
            ...props.metadata?.filediff,
            status: "modified",
          })
          const fileDiff = diff.fileDiff
          if (fileDiff) return { fileDiff, hunkSeparators: fileDiff.isPartial ? "simple" : "line-info-basic" }
        }
      } catch {}

      return {
        before: {
          name: props.metadata?.filediff?.file || props.input.filePath,
          contents: props.metadata?.filediff?.before || props.input.oldString || "",
        },
        after: {
          name: props.metadata?.filediff?.file || props.input.filePath,
          contents: props.metadata?.filediff?.after || props.input.newString || "",
        },
      }
    })

    return (
      <div data-component="edit-tool">
        <BasicTool
          {...props}
          icon="code-lines"
          defer
          trigger={
            <EditTrigger
              filename={filename()}
              filePath={props.input.filePath}
              pending={pending()}
              filediff={props.metadata.filediff}
            />
          }
        >
          <Show when={path()}>
            <ToolFileAccordion
              path={path()}
              actions={
                <Show when={!pending() && props.metadata.filediff}>
                  <DiffChanges changes={props.metadata.filediff!} />
                </Show>
              }
            >
              <div data-component="edit-content">
                <Dynamic component={fileComponent} mode="diff" {...fileCompProps()} />
              </div>
            </ToolFileAccordion>
          </Show>
          <DiagnosticsDisplay diagnostics={diagnostics()} />
        </BasicTool>
      </div>
    )
  },
})
