/**
 * Background-process ownership per session group: leaving a session stops the
 * processes it started, unless the next session belongs to the same group.
 */

import { createEffect, onCleanup } from "solid-js"
import type { useSDK } from "@tui/context/sdk"
import type { useSync } from "@tui/context/sync"
import type { useProject } from "@tui/context/project"
import type { SessionRoute } from "@tui/context/route"
import * as Log from "@nocowboy/core/util/log"

export type SessionProcessInput = {
  route: SessionRoute
  sync: ReturnType<typeof useSync>
  sdk: ReturnType<typeof useSDK>
  project: ReturnType<typeof useProject>
}

export function createSessionProcess(input: SessionProcessInput) {
  function processGroup(sessionID: string) {
    const info = input.sync.session.get(sessionID)
    return info?.parentID ?? info?.id ?? sessionID
  }

  function processSessions(sessionID: string) {
    const group = processGroup(sessionID)
    const ids = new Set([sessionID, group])
    for (const item of input.sync.data.session) {
      if (item.id === group || item.parentID === group) ids.add(item.id)
    }
    return Array.from(ids)
  }

  function stopProcesses(sessionID: string) {
    const workspace = input.project.workspace.current()
    for (const id of processSessions(sessionID)) {
      void input.sdk.client.backgroundProcess.stopSession({ sessionID: id, workspace }).catch((err) => {
        Log.Default.warn("failed to stop session background processes", { sessionID: id, err })
      })
    }
  }

  let processSessionID = input.route.sessionID
  createEffect(() => {
    const next = input.route.sessionID
    if (processSessionID === next) return
    const prev = processSessionID
    processSessionID = next
    if (processGroup(prev) === processGroup(next)) return
    stopProcesses(prev)
  })
  onCleanup(() => {
    stopProcesses(processSessionID)
  })

  return { processGroup, processSessions, stopProcesses }
}
