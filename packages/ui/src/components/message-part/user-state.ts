/**
 * The copy and revert behaviour of a user turn, kept apart from its markup.
 */

import { createStore } from "solid-js/store"
import type { UserMessage } from "@nocowboy/sdk/v2"
import type { UserActions } from "./types"

export function createUserMessageState(props: { message: UserMessage; text: () => string; actions?: UserActions }) {
  const [state, setState] = createStore({ copied: false, busy: false })

  const handleCopy = async () => {
    const content = props.text()
    if (!content) return
    await navigator.clipboard.writeText(content)
    setState("copied", true)
    setTimeout(() => setState("copied", false), 2000)
  }

  const revert = () => {
    const act = props.actions?.revert
    if (!act || state.busy) return
    setState("busy", true)
    void Promise.resolve()
      .then(() => act({ sessionID: props.message.sessionID, messageID: props.message.id }))
      .finally(() => setState("busy", false))
  }

  return { copied: () => state.copied, busy: () => state.busy, handleCopy, revert }
}
