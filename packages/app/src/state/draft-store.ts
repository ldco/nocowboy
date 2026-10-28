/**
 * Per-session prompt drafts.
 *
 * The composer talks to a `DraftStore` port, never to `localStorage` directly,
 * so a phone whose storage is full, disabled in private mode, or holding a
 * half-written value from an older build still has a working text field.
 */

export type StoragePort = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type PromptDraft = {
  text: string
  updatedAt: number
  /** True when the last submit was queued behind a busy session. */
  queued?: boolean
}

export type DraftStore = {
  read(key: string): PromptDraft | undefined
  /** Returns false when the device refused the write (quota/private mode). */
  write(key: string, draft: PromptDraft): boolean
  clear(key: string): void
}

export const DRAFT_KEY_PREFIX = "nocowboy.prompt-draft"

export function draftKeyFor(sessionID: string | undefined, scope = "default"): string {
  return sessionID ? `${DRAFT_KEY_PREFIX}:session:${sessionID}` : `${DRAFT_KEY_PREFIX}:new:${scope}`
}

function validDraft(value: unknown): value is PromptDraft {
  if (!value || typeof value !== "object") return false
  const draft = value as Record<string, unknown>
  return typeof draft.text === "string" && typeof draft.updatedAt === "number"
}

export function createDraftStore(storage: StoragePort | undefined): DraftStore {
  return {
    read(key) {
      if (!storage) return undefined
      let raw: string | null
      try {
        raw = storage.getItem(key)
      } catch {
        return undefined
      }
      if (!raw) return undefined
      try {
        const parsed: unknown = JSON.parse(raw)
        if (!validDraft(parsed)) {
          // A schema change or a half-written value: drop it rather than
          // restoring garbage into the composer.
          try {
            storage.removeItem(key)
          } catch {
            // ignore
          }
          return undefined
        }
        return { text: parsed.text, updatedAt: parsed.updatedAt, queued: parsed.queued === true }
      } catch {
        try {
          storage.removeItem(key)
        } catch {
          // ignore
        }
        return undefined
      }
    },
    write(key, draft) {
      if (!storage) return false
      try {
        storage.setItem(key, JSON.stringify(draft))
        return true
      } catch {
        return false
      }
    },
    clear(key) {
      if (!storage) return
      try {
        storage.removeItem(key)
      } catch {
        // A failed clear must not break the composer.
      }
    },
  }
}

function browserStorage(): StoragePort | undefined {
  if (typeof localStorage === "undefined") return undefined
  return localStorage
}

export function createLocalDraftStore(storage: StoragePort | undefined = browserStorage()): DraftStore {
  return createDraftStore(storage)
}
