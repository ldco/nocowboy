/**
 * Session-scoped palette entries of the prompt: the bounded interrupt and the
 * workspace warp. Split from the draft commands so each file stays one topic.
 */

import type { KeyEvent, Renderable } from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { isTurnAbortTimeout, turnAbortSignal } from "@/nocowboy/cli/cmd/tui/abort-turn"
import { Flag } from "@nocowboy/core/flag/flag"
import { openWorkspaceSelect } from "@/nocowboy/cli/cmd/tui/component/dialog-workspace-create"
import type { PromptCommandEntry, PromptCommands } from "./commands"

/** ESC: the same bounded two-press abort the keymap runs. */
export function sessionInterruptCommand(ctx: PromptCommands): PromptCommandEntry {
  const { dialog, store, setStore, props, auto, sdk, toast, t } = ctx
  return {
    title: "Interrupt session",
    name: "session.interrupt",
    category: "Session",
    hidden: true,
    // No `enabled: status !== idle`: the stuck case is exactly a session the
    // server already reports idle while a persisted tool part still spins.
    // ESC must be able to reach the abort/settle path in that state too.
    run: () => {
      if (auto()?.visible) return
      // Do NOT gate on input()?.focused: while a long tool runs the human is
      // often reading the transcript, and ESC must still stop the turn.
      // Dialog/autocomplete states are already handled by the key matcher.
      // TODO: this should be its own command
      if (store.mode === "shell") {
        setStore("mode", "normal")
        return
      }
      if (!props.sessionID) return

      setStore("interrupt", store.interrupt + 1)

      setTimeout(() => {
        setStore("interrupt", 0)
      }, 5000)

      if (store.interrupt >= 2) {
        setStore("interrupt", 0)
        const sessionID = props.sessionID
        void sdk.client.session
          .abort({ sessionID }, { signal: turnAbortSignal() })
          .then(() => {
            toast.show({ variant: "info", message: t("status.interruptStopped") })
          })
          .catch((error: unknown) => {
            toast.show({
              variant: "error",
              message: isTurnAbortTimeout(error)
                ? t("status.interruptTimeout")
                : error instanceof Error
                  ? error.message
                  : t("status.interruptFailed"),
            })
          })
      }
      dialog.clear()
    },
  }
}

/** Switch the workspace the session runs in. */
export function workspaceWarpCommand(ctx: PromptCommands): PromptCommandEntry {
  const { dialog, sdk, sync, project, toast, warpSession } = ctx
  return {
    title: "Warp",
    desc: "Change the workspace for the session",
    name: "workspace.set",
    category: "Session",
    enabled: Flag.NOCOWBOY_EXPERIMENTAL_WORKSPACES,
    slashName: "warp",
    run: () => {
      void openWorkspaceSelect({
        dialog,
        sdk,
        sync,
        project,
        toast,
        onSelect: (selection) => {
          void warpSession(selection)
        },
      })
    },
  }
}
