/**
 * The task tool: a subagent run, linking to the child session when the host
 * can navigate to it.
 */

import { createMemo, Show } from "solid-js"
import { useLocation } from "@solidjs/router"
import { useData } from "../../../context"
import { useI18n } from "../../../context/i18n"
import { BasicTool } from "../../basic-tool"
import { TaskTrigger } from "./task-trigger"
import { ToolRegistry } from "../registry"
import { sessionLink, taskSession } from "../links"
import { taskAgent } from "../tool-info"

ToolRegistry.register({
  name: "task",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const location = useLocation()
    const childSessionId = createMemo(() => {
      const value = props.metadata.sessionId
      if (typeof value === "string" && value) return value
      return taskSession(props.input, location.pathname, data.store.session, data.store.agent)
    })
    const agent = createMemo(() => taskAgent(props.input.subagent_type, data.store.agent))
    const title = createMemo(() => agent().name ?? i18n.t("ui.tool.agent.default"))
    const tone = createMemo(() => agent().color)
    const subtitle = createMemo(() => {
      const value =
        typeof props.input.description === "string" && props.input.description
          ? props.input.description
          : childSessionId()
      if (!value) return value
      if (props.metadata.background === true) return `${value} (background)`
      return value
    })
    const running = createMemo(() => props.status === "pending" || props.status === "running")

    const href = createMemo(() => sessionLink(childSessionId(), location.pathname, data.sessionHref))
    const clickable = createMemo(() => !!(childSessionId() && (data.navigateToSession || href())))

    const open = () => {
      const id = childSessionId()
      if (!id) return
      if (data.navigateToSession) {
        data.navigateToSession(id)
        return
      }
      const value = href()
      if (value) window.location.assign(value)
    }

    const navigate = (event: MouseEvent) => {
      if (!data.navigateToSession) return
      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      open()
    }

    return (
      <BasicTool
        icon="task"
        status={props.status}
        trigger={
          <TaskTrigger
            running={running()}
            title={title()}
            subtitle={subtitle()}
            tone={tone()}
            clickable={clickable()}
          />
        }
        hideDetails
        triggerHref={href()}
        clickable={clickable()}
        onTriggerClick={navigate}
      />
    )
  },
})
