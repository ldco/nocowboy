/**
 * The palette entry every session command module returns. One shared shape keeps
 * the list spreadable: the transcript merges five producers into a single
 * keymap registry.
 */

export type SessionCommand = {
  title: string
  value: string
  category: string
  description?: string
  suggested?: boolean
  enabled?: boolean
  hidden?: boolean
  slash?: { name: string; aliases?: string[] }
  run: () => void | Promise<void>
}
