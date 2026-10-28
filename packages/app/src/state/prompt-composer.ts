/**
 * Phone prompt composer state machine.
 *
 * DOM-free on purpose, like `voice-input.ts`: tests drive it against a real
 * `Bun.serve` fake and assert the exact `prompt_async` payload, the draft that
 * survives a failure, and that a send never waits for the assistant reply.
 */
import type { ApiClient } from "../api/client"
import type {
  AgentInfo,
  PromptModelRef,
  PromptPart,
  PromptPayload,
  ProviderInfo,
  SessionInfo,
} from "../api/types"
import { createLocalDraftStore, draftKeyFor, type DraftStore, type PromptDraft } from "./draft-store"

export type ComposerStatus = "idle" | "sending" | "queued" | "sent" | "failed"

export type ComposerAttachment = {
  readonly id: string
  readonly name: string
  readonly mime: string
  readonly size: number
  /** `data:` URL sent as the file part's `url`. */
  readonly url: string
}

export type ComposerSnapshot = {
  readonly text: string
  readonly status: ComposerStatus
  readonly sessionID?: string
  readonly model?: PromptModelRef
  readonly agent?: string
  readonly attachments: ComposerAttachment[]
  readonly providers: ProviderInfo[]
  readonly agents: AgentInfo[]
  /** Send failure. The text is always still in `text` when this is set. */
  readonly error?: string
  /** Visible "queued" explanation (busy session). */
  readonly notice?: string
  /** Visible rejection of an attachment (too large / unsupported type). */
  readonly attachmentError?: string
  readonly retryable: boolean
  /** False when the device refused to persist the draft (quota/private mode). */
  readonly draftSaved: boolean
  readonly sentAt?: number
}

export type AttachmentInput = {
  readonly name: string
  readonly type: string
  readonly size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

/** The composer only needs these four client methods. */
export type ComposerApi = Pick<ApiClient, "createSession" | "sendPromptParts" | "listProviders" | "listAgents">

export type BusyPolicy = "queue" | "refuse"

export type PromptComposerOptions = {
  readonly api: ComposerApi
  /** Base key for a new prompt. Session keys are derived from the session id. */
  readonly draftKey?: string
  readonly store?: DraftStore
  readonly sessionID?: string
  readonly busy?: () => boolean
  readonly busyPolicy?: BusyPolicy
  readonly now?: () => number
  readonly maxAttachmentBytes?: number
  readonly onSessionCreated?: (session: SessionInfo) => void
}

export const DEFAULT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

export const QUEUED_NOTICE = "Queued — this prompt will be sent when the session is idle."
export const BUSY_REFUSED =
  "The session is busy, so this prompt was not sent. Wait for it to finish, or send again to queue it."

const UNSUPPORTED_ATTACHMENT = "Only photos and plain text files can be attached."
const EMPTY_TYPE = "Choose a photo or a plain text file."

function isAllowedMime(mime: string): boolean {
  return mime.startsWith("image/") || mime === "text/plain"
}

function failureMessage(error: unknown, hasAttachments: boolean): string {
  const detail = error instanceof Error && error.message ? error.message : String(error)
  // Attachments are deliberately not persisted, so never promise more than the
  // text survives a reload.
  const kept = hasAttachments
    ? "Your text is saved on this device, and the attached files are still on this screen — re-attach them after a reload."
    : "Your text is saved on this device — retry when the connection is back."
  return `Could not send the prompt. ${kept} (${detail})`
}

function base64(bytes: Uint8Array): string {
  let binary = ""
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function dataUrl(mime: string, buffer: ArrayBuffer): string {
  return `data:${mime};base64,${base64(new Uint8Array(buffer))}`
}

export class PromptComposer {
  readonly #api: ComposerApi
  readonly #store: DraftStore
  readonly #busy: () => boolean
  readonly #busyPolicy: BusyPolicy
  readonly #now: () => number
  readonly #maxAttachmentBytes: number
  readonly #onSessionCreated?: (session: SessionInfo) => void
  readonly #listeners = new Set<() => void>()
  readonly #baseDraftKey: string
  #generation = 0
  #attachmentSeq = 0
  #disposed = false
  #snapshot: ComposerSnapshot = {
    text: "",
    status: "idle",
    attachments: [],
    providers: [],
    agents: [],
    retryable: false,
    draftSaved: true,
  }

  constructor(options: PromptComposerOptions) {
    this.#api = options.api
    this.#store = options.store ?? createLocalDraftStore()
    this.#busy = options.busy ?? (() => false)
    this.#busyPolicy = options.busyPolicy ?? "queue"
    this.#now = options.now ?? (() => Date.now())
    this.#maxAttachmentBytes = options.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES
    this.#onSessionCreated = options.onSessionCreated
    this.#baseDraftKey = options.draftKey ?? draftKeyFor(options.sessionID)
    if (options.sessionID) this.#snapshot = { ...this.#snapshot, sessionID: options.sessionID }
  }

  getSnapshot = (): ComposerSnapshot => this.#snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #update(patch: Partial<ComposerSnapshot>): void {
    // The snapshot keeps changing after unmount so an in-flight send can still
    // persist/clear the draft; listeners are simply gone.
    this.#snapshot = { ...this.#snapshot, ...patch }
    if (this.#disposed) return
    for (const listener of this.#listeners) listener()
  }

  #key(): string {
    return this.#snapshot.sessionID ? draftKeyFor(this.#snapshot.sessionID) : this.#baseDraftKey
  }

  /** Reads the draft for this session (called on mount and after a reload). */
  restore(): void {
    const draft = this.#store.read(this.#key())
    if (!draft) return
    const queued = draft.queued === true
    this.#update({
      text: draft.text,
      status: queued ? "queued" : "idle",
      notice: queued ? QUEUED_NOTICE : undefined,
      retryable: queued,
      draftSaved: true,
    })
  }

  /** Typing never sends. The draft is written on every change. */
  setText(text: string): void {
    const sentReset = this.#snapshot.status === "sent"
    this.#update({
      text,
      ...(sentReset ? { status: "idle" as const, sentAt: undefined } : {}),
    })
    this.#persist(this.#snapshot.status === "queued")
  }

  setModel(model: PromptModelRef | undefined): void {
    this.#update({ model })
  }

  setAgent(agent: string | undefined): void {
    this.#update({ agent: agent || undefined })
  }

  /** `/provider` and `/agent`; a failure leaves the defaults in place. */
  async loadCatalog(): Promise<void> {
    try {
      const [catalog, agents] = await Promise.all([this.#api.listProviders(), this.#api.listAgents()])
      if (this.#disposed) return
      this.#update({ providers: catalog.all, agents })
    } catch {
      // Catalogues are optional: sending still works with the project defaults.
    }
  }

  /**
   * Converts a camera photo or chosen file into a `file` part. The size cap and
   * the type allow-list run before any bytes are read.
   */
  async attach(file: AttachmentInput): Promise<boolean> {
    const mime = (file.type || "").toLowerCase()
    if (!mime) {
      this.#update({ attachmentError: EMPTY_TYPE })
      return false
    }
    if (!isAllowedMime(mime)) {
      this.#update({ attachmentError: UNSUPPORTED_ATTACHMENT })
      return false
    }
    if (file.size > this.#maxAttachmentBytes) {
      const limit = Math.round(this.#maxAttachmentBytes / (1024 * 1024))
      this.#update({ attachmentError: `"${file.name}" is too large (max ${limit} MB).` })
      return false
    }
    try {
      const url = dataUrl(mime, await file.arrayBuffer())
      if (this.#disposed) return false
      const attachment: ComposerAttachment = {
        id: `att_${++this.#attachmentSeq}`,
        name: file.name || "attachment",
        mime,
        size: file.size,
        url,
      }
      this.#update({
        attachments: [...this.#snapshot.attachments, attachment],
        attachmentError: undefined,
        error: undefined,
      })
      return true
    } catch {
      this.#update({ attachmentError: `Could not read "${file.name}".` })
      return false
    }
  }

  removeAttachment(id: string): void {
    this.#update({ attachments: this.#snapshot.attachments.filter((item) => item.id !== id) })
  }

  /**
   * The Send tap. Resolves true only after the server accepted the prompt
   * (204). A second call while a send is in flight is a no-op.
   */
  async submit(): Promise<boolean> {
    if (this.#disposed || this.#snapshot.status === "sending") return false
    const text = this.#snapshot.text.trim()
    if (!text && this.#snapshot.attachments.length === 0) return false

    if (this.#busy()) {
      if (this.#busyPolicy === "refuse") {
        this.#update({
          status: "failed",
          error: BUSY_REFUSED,
          notice: undefined,
          retryable: true,
          sentAt: undefined,
        })
        return false
      }
      this.#update({
        status: "queued",
        notice: QUEUED_NOTICE,
        error: undefined,
        retryable: true,
        sentAt: undefined,
      })
      this.#persist(true)
      return false
    }

    return this.#send(text)
  }

  /** Called by the view when the session turns idle. Sends at most once. */
  async flushQueued(): Promise<boolean> {
    if (this.#disposed || this.#snapshot.status !== "queued") return false
    if (this.#snapshot.text.trim().length === 0 && this.#snapshot.attachments.length === 0) {
      this.#update({ status: "idle", notice: undefined, retryable: false })
      this.#clearDrafts()
      return false
    }
    if (this.#busy()) return false
    return this.#send(this.#snapshot.text.trim())
  }

  async #send(text: string): Promise<boolean> {
    const generation = ++this.#generation
    // Freeze exactly what this request submits. The field stays editable while
    // the request is in flight, so a later 204 may only clear this snapshot.
    const submittedText = this.#snapshot.text
    const submittedAttachments = this.#snapshot.attachments
    this.#update({ status: "sending", error: undefined, notice: undefined, attachmentError: undefined })

    let sessionID = this.#snapshot.sessionID
    try {
      if (!sessionID) {
        const created = await this.#api.createSession({})
        if (generation !== this.#generation) return false
        sessionID = created.id
        this.#update({ sessionID })
        this.#onSessionCreated?.(created)
        this.#persist(false)
      }

      await this.#api.sendPromptParts(sessionID, this.#payload(text, submittedAttachments))
      if (generation !== this.#generation) return false

      if (this.#snapshot.text !== submittedText || this.#snapshot.attachments !== submittedAttachments) {
        // Text or files arrived while the request was in flight. Keep them and
        // persist the draft without a `queued` flag: the user's newest text is
        // neither dropped nor sent by the idle flush.
        this.#update({
          status: "sent",
          error: undefined,
          notice: undefined,
          attachmentError: undefined,
          retryable: false,
          sentAt: this.#now(),
        })
        this.#persist(false)
        return true
      }

      this.#clearDrafts()
      this.#update({
        text: "",
        attachments: [],
        status: "sent",
        error: undefined,
        notice: undefined,
        attachmentError: undefined,
        retryable: false,
        draftSaved: true,
        sentAt: this.#now(),
      })
      return true
    } catch (error) {
      if (generation !== this.#generation) return false
      // Text and attachments stay exactly as the user left them; the draft was
      // never cleared, so reload/backgrounding restores the same prompt.
      this.#update({
        status: "failed",
        error: failureMessage(error, this.#snapshot.attachments.length > 0),
        notice: undefined,
        retryable: true,
        sentAt: undefined,
      })
      this.#persist(false)
      return false
    }
  }

  #payload(text: string, attachments: readonly ComposerAttachment[]): PromptPayload {
    const parts: PromptPart[] = []
    if (text) parts.push({ type: "text", text })
    for (const attachment of attachments) {
      parts.push({
        type: "file",
        mime: attachment.mime,
        filename: attachment.name,
        url: attachment.url,
      })
    }
    const payload: PromptPayload = { parts }
    if (this.#snapshot.model) payload.model = this.#snapshot.model
    if (this.#snapshot.agent) payload.agent = this.#snapshot.agent
    return payload
  }

  /** Keys that must hold the draft: the session key and, for a prompt that
   *  created its session, the `/compose` key so a reload of either screen
   *  restores the same text. */
  #draftKeys(): string[] {
    const current = this.#key()
    return this.#snapshot.sessionID && this.#baseDraftKey !== current
      ? [current, this.#baseDraftKey]
      : [current]
  }

  #clearDrafts(): void {
    for (const key of this.#draftKeys()) this.#store.clear(key)
  }

  #persist(queued: boolean): void {
    const text = this.#snapshot.text
    if (!text && !queued) {
      this.#clearDrafts()
      if (this.#snapshot.draftSaved !== true) this.#update({ draftSaved: true })
      return
    }
    const draft: PromptDraft = { text, updatedAt: this.#now(), ...(queued ? { queued: true } : {}) }
    let saved = true
    for (const key of this.#draftKeys()) saved = this.#store.write(key, draft) && saved
    if (saved !== this.#snapshot.draftSaved) this.#update({ draftSaved: saved })
  }

  dispose(): void {
    this.#disposed = true
    this.#listeners.clear()
  }
}

export function createPromptComposer(options: PromptComposerOptions): PromptComposer {
  return new PromptComposer(options)
}
