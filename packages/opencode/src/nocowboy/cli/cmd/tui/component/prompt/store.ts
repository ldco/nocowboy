/** The prompt component's reactive store shape, shared by the extracted blocks. */

import type { PromptInfo } from "@tui/context/prompt"

export type PromptStoreState = {
  prompt: PromptInfo
  mode: "normal" | "shell"
  extmarkToPartIndex: Map<number, number>
  interrupt: number
  exitPress: number
  placeholder: number
}
