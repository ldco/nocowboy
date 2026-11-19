/**
 * The session screen exposes its render scope to the message and tool
 * components: width, display toggles and the synced stores. They live in their
 * own module so a component can be moved out of `index.tsx` without importing
 * the screen itself.
 */

import { createContext, useContext } from "solid-js"
import type { Provider } from "@nocowboy/sdk/v2"
import type { useSync } from "@tui/context/sync"
import type { useTuiConfig } from "@tui/context/tui-config"
import type { ThinkingMode } from "@tui/context/thinking"

export type SessionScope = {
  width: number
  sessionID: string
  conceal: () => boolean
  thinkingMode: () => ThinkingMode
  showThinking: () => boolean
  showTimestamps: () => boolean
  showDetails: () => boolean
  showGenericToolOutput: () => boolean
  diffWrapMode: () => "word" | "none"
  providers: () => ReadonlyMap<string, Provider>
  sync: ReturnType<typeof useSync>
  tui: ReturnType<typeof useTuiConfig>
}

export const sessionScope = createContext<SessionScope>()

export function use() {
  const ctx = useContext(sessionScope)
  if (!ctx) throw new Error("useContext must be used within a Session component")
  return ctx
}
