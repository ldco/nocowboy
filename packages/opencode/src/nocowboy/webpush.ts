/**
 * Web Push delivery for approvals that need a human.
 *
 * A session that blocks on `permission.asked`, `question.asked` or
 * `suggestion.shown` is useless on a phone that is in a pocket. This service
 * keeps per-device PushSubscriptions in the same local JSON-state convention as
 * the rest of `Global.Path.data`, encrypts a tiny notification with
 * aes128gcm (RFC 8291) and sends it with a VAPID ES256 JWT (RFC 8292).
 *
 * Deliberately no dependency: `node:crypto` provides ECDH P-256, HKDF-SHA256,
 * AES-128-GCM and ECDSA, which is the entire Web Push crypto stack.
 *
 * The payload is content-free by design: session title, a generic body and the
 * identifiers needed to deep-link the exact approval. Prompt text, file names
 * and diffs never enter the notification path.
 */
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { Permission } from "@/permission"
import { Question } from "@/question"
import { Suggestion } from "@/nocowboy/suggestion"
import { Database } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { eq } from "drizzle-orm"
import type { SessionID } from "@/session/schema"
import { Global } from "@nocowboy/core/global"
import * as Log from "@nocowboy/core/util/log"
import { Layer, Context } from "effect"
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type ECDH,
  type KeyObject,
} from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"

const log = Log.create({ service: "webpush" })

export const KINDS = ["permission", "question", "suggestion"] as const
export type Kind = (typeof KINDS)[number]

export type SubscriptionKeys = {
  /** Uncompressed P-256 point, base64url (65 bytes). */
  readonly p256dh: string
  /** 16-byte auth secret, base64url. */
  readonly auth: string
}

export type SubscriptionInput = {
  readonly endpoint: string
  readonly keys: SubscriptionKeys
  readonly userAgent?: string
}

export type StoredSubscription = SubscriptionInput & {
  readonly id: string
  readonly createdAt: number
}

export type PushRequest = {
  readonly endpoint: string
  readonly headers: Record<string, string>
  readonly body: Uint8Array
  readonly kind: Kind
  readonly requestID: string
}

export type SendResult = { readonly status: number }
export type SendPort = (request: PushRequest) => Promise<SendResult>

export type VapidKeys = {
  /** Raw uncompressed P-256 public key, base64url. Sent as the `k` parameter. */
  readonly publicKey: string
  /** Raw 32-byte private scalar, base64url. Never leaves the local state file. */
  readonly privateKey: string
}

type State = {
  vapid: VapidKeys
  subscriptions: StoredSubscription[]
  delivered: string[]
}

export type Options = {
  /** State file. Defaults to `NOCOWBOY_WEBPUSH_FILE` or `<data>/webpush.json`. */
  readonly file?: string
  /** VAPID contact (`mailto:` or https URL). */
  readonly subject?: string
  /** Network send port; tests inject one, production uses `fetch`. */
  readonly send?: SendPort
  /** Session title lookup. Defaults to the session table. */
  readonly titleOf?: (sessionID: string) => string | undefined
  /** Clock override for tests. */
  readonly now?: () => number
}

export const DEFAULT_SUBJECT = "mailto:hello@nocowboy.dev"
const DELIVERED_LIMIT = 500
const RECORD_SIZE = 4096
const TTL_SECONDS = 300
const JWT_LIFETIME_SECONDS = 12 * 60 * 60

function stateFile(options: Options): string {
  return (
    options.file ??
    process.env["NOCOWBOY_WEBPUSH_FILE"] ??
    path.join(Global.Path.data, "webpush.json")
  )
}

function defaultTitle(sessionID: string): string | undefined {
  try {
    const row = Database.use((db) =>
      db
        .select({ title: SessionTable.title })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID as SessionID))
        .get(),
    )
    return row?.title
  } catch {
    return undefined
  }
}

function b64url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url")
}

function fromB64url(value: string): Buffer {
  return Buffer.from(value, "base64url")
}

function privateKeyFromRaw(keys: VapidKeys): KeyObject {
  const pub = fromB64url(keys.publicKey)
  if (pub.length !== 65 || pub[0] !== 0x04)
    throw new Error("stored VAPID public key is malformed")
  return createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: b64url(pub.subarray(1, 33)),
      y: b64url(pub.subarray(33, 65)),
      d: keys.privateKey,
    },
    format: "jwk",
  })
}

export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  })
  const pub = publicKey.export({ format: "jwk" }) as { x: string; y: string }
  const priv = privateKey.export({ format: "jwk" }) as { d: string }
  return {
    publicKey: b64url(
      Buffer.concat([
        Buffer.from([0x04]),
        fromB64url(pub.x),
        fromB64url(pub.y),
      ]),
    ),
    privateKey: priv.d,
  }
}

/**
 * VAPID Authorization header (RFC 8292): an ES256 JWT bound to the push
 * service origin, plus the raw public key the service can verify it with.
 */
export function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  nowSeconds = Math.floor(Date.now() / 1000),
  subject = DEFAULT_SUBJECT,
): string {
  const url = new URL(endpoint)
  const header = b64url(
    Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })),
  )
  const claims = b64url(
    Buffer.from(
      JSON.stringify({
        aud: url.origin,
        exp: nowSeconds + JWT_LIFETIME_SECONDS,
        sub: subject,
      }),
    ),
  )
  const signingInput = `${header}.${claims}`
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: privateKeyFromRaw(keys),
    dsaEncoding: "ieee-p1363",
  })
  return `vapid t=${signingInput}.${b64url(signature)}, k=${keys.publicKey}`
}

/**
 * aes128gcm content encoding (RFC 8188) with the Web Push key derivation of
 * RFC 8291. Returns the complete request body: salt, record size, key id
 * (the ephemeral public key) and the sealed record.
 */
export function encryptPayload(
  plaintext: Uint8Array,
  keys: SubscriptionKeys,
  options: { salt?: Uint8Array; ecdh?: ECDH } = {},
): { body: Uint8Array; salt: Uint8Array; ephemeralPublic: Uint8Array } {
  const rawSubscriptionKey = fromB64url(keys.p256dh)
  if (rawSubscriptionKey.length !== 65 || rawSubscriptionKey[0] !== 0x04)
    throw new Error("subscription p256dh must be an uncompressed P-256 point")
  if (plaintext.length > RECORD_SIZE - 16 - 4 - 1 - 65 - 16 - 1) {
    throw new Error(
      `push payload exceeds one aes128gcm record: ${plaintext.length} bytes`,
    )
  }

  const ecdh = options.ecdh ?? createECDH("prime256v1")
  if (!options.ecdh) ecdh.generateKeys()
  const ephemeralPublic = ecdh.getPublicKey()
  const sharedSecret = ecdh.computeSecret(rawSubscriptionKey)
  const authSecret = fromB64url(keys.auth)
  if (authSecret.length !== 16)
    throw new Error("subscription auth secret must be 16 bytes")

  const salt = options.salt ? Buffer.from(options.salt) : randomBytes(16)
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    rawSubscriptionKey,
    ephemeralPublic,
  ])
  const prk = Buffer.from(
    hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32),
  )
  const cek = Buffer.from(
    hkdfSync(
      "sha256",
      prk,
      salt,
      Buffer.from("Content-Encoding: aes128gcm\0"),
      16,
    ),
  )
  const nonce = Buffer.from(
    hkdfSync("sha256", prk, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
  )

  const cipher = createCipheriv("aes-128-gcm", cek, nonce)
  const sealed = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])])),
    cipher.final(),
    cipher.getAuthTag(),
  ])

  const header = Buffer.alloc(16 + 4 + 1)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE, 16)
  header.writeUInt8(ephemeralPublic.length, 20)
  const body = Buffer.concat([header, ephemeralPublic, sealed])
  return {
    body: new Uint8Array(body),
    salt: new Uint8Array(salt),
    ephemeralPublic: new Uint8Array(ephemeralPublic),
  }
}

export type Notification = {
  readonly kind: Kind
  readonly sessionID: string
  readonly requestID: string
}

const KIND_BODY: Record<Kind, string> = {
  permission: "Permission needed",
  question: "Question needs an answer",
  suggestion: "Suggestion needs input",
}

/** The only fields that ever enter a push payload. No prompt, files or diff. */
export function notificationPayload(input: {
  kind: Kind
  sessionID: string
  requestID: string
  title?: string
}): {
  title: string
  body: string
  kind: Kind
  sessionID: string
  requestID: string
  url: string
} {
  return {
    title: input.title?.trim() || "NoCowboy session",
    body: KIND_BODY[input.kind],
    kind: input.kind,
    sessionID: input.sessionID,
    requestID: input.requestID,
    url: `/sessions/${encodeURIComponent(input.sessionID)}?request=${encodeURIComponent(input.requestID)}&kind=${input.kind}`,
  }
}

function readState(file: string): State | undefined {
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<State>
    if (!parsed || typeof parsed !== "object") return undefined
    const vapid = parsed.vapid
    if (
      !vapid ||
      typeof vapid.publicKey !== "string" ||
      typeof vapid.privateKey !== "string" ||
      fromB64url(vapid.publicKey).length !== 65 ||
      fromB64url(vapid.publicKey)[0] !== 0x04 ||
      fromB64url(vapid.privateKey).length !== 32
    ) {
      return undefined
    }
    const subscriptions = Array.isArray(parsed.subscriptions)
      ? parsed.subscriptions.filter(validSubscription)
      : []
    const delivered = Array.isArray(parsed.delivered)
      ? parsed.delivered
          .filter((id): id is string => typeof id === "string")
          .slice(-DELIVERED_LIMIT)
      : []
    return { vapid, subscriptions, delivered }
  } catch {
    return undefined
  }
}

function validSubscription(value: unknown): value is StoredSubscription {
  if (!value || typeof value !== "object") return false
  const item = value as Partial<StoredSubscription>
  if (typeof item.endpoint !== "string" || typeof item.id !== "string")
    return false
  if (!item.keys || typeof item.keys !== "object") return false
  if (
    typeof item.keys.p256dh !== "string" ||
    typeof item.keys.auth !== "string"
  )
    return false
  try {
    const p256dh = fromB64url(item.keys.p256dh)
    const auth = fromB64url(item.keys.auth)
    if (!(p256dh.length === 65 && p256dh[0] === 0x04 && auth.length === 16))
      return false
    // The endpoint is a server-side fetch target, so the allowlist must hold
    // for every row that ever reaches `handle()` — not just at subscribe time.
    // A row persisted before the allowlist existed (or a hand-edited state
    // file) is dropped here, on load, instead of being POSTed later.
    validateEndpoint(item.endpoint)
    return true
  } catch {
    return false
  }
}

function writeState(file: string, state: State): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  })
  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows has no POSIX modes; the file is still written atomically.
  }
  renameSync(tmp, file)
}

function subscriptionID(endpoint: string): string {
  return `wp_${Buffer.from(endpoint).toString("base64url").slice(0, 24)}`
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"])

function validateEndpoint(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("push subscription endpoint must be an absolute URL")
  }
  // The server POSTs to this endpoint on every approval, so only the encrypted
  // HTTPS push services are accepted. Plain HTTP is a deliberate loopback-only
  // exception for local development (a dev push service cannot get a cert).
  if (url.protocol !== "https:") {
    if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
      throw new Error(
        "push subscription endpoint must use https; plain http is only allowed on localhost, 127.0.0.1 or [::1] for development",
      )
    }
  }
  return url.href
}

const defaultSend: SendPort = async (request) => {
  const response = await fetch(request.endpoint, {
    method: "POST",
    headers: request.headers,
    body: request.body as unknown as BodyInit,
    signal: AbortSignal.timeout(10_000),
  })
  return { status: response.status }
}

export interface Client {
  readonly file: string
  vapidPublicKey(): string
  list(): StoredSubscription[]
  subscribe(input: SubscriptionInput): StoredSubscription
  unsubscribe(endpoint: string): boolean
  handle(input: Notification): Promise<void>
}

export function createClient(options: Options = {}): Client {
  const file = stateFile(options)
  const send = options.send ?? defaultSend
  const now = options.now ?? Date.now
  const titleOf = options.titleOf ?? defaultTitle
  const subject = options.subject ?? DEFAULT_SUBJECT

  // Do not touch the disk while the server is merely building its route
  // layers. A VAPID key that has never enrolled a device is safe to regenerate,
  // and the first `subscribe` writes the key together with the subscription.
  let state = readState(file)
  if (!state) state = { vapid: generateVapidKeys(), subscriptions: [], delivered: [] }
  const loaded = state

  const reload = (): State => {
    const next = readState(file)
    if (!next) return loaded
    // Adopt the persisted VAPID key too: the HTTP layer and the process-wide
    // subscriber are separate clients, and both must sign with the key the
    // browser used as `applicationServerKey`.
    loaded.vapid = next.vapid
    loaded.subscriptions = next.subscriptions
    loaded.delivered = next.delivered
    return loaded
  }

  const save = () => writeState(file, loaded)

  return {
    file,
    vapidPublicKey: () => {
      reload()
      return loaded.vapid.publicKey
    },
    list: () => {
      reload()
      return loaded.subscriptions.map((item) => ({
        ...item,
        keys: { ...item.keys },
      }))
    },
    subscribe(input) {
      reload()
      const endpoint = validateEndpoint(input.endpoint)
      if (
        !validSubscription({
          id: subscriptionID(endpoint),
          createdAt: now(),
          ...input,
          endpoint,
        })
      ) {
        throw new Error(
          "push subscription keys are not a 65-byte P-256 point and a 16-byte auth secret",
        )
      }
      const next: StoredSubscription = {
        id: subscriptionID(endpoint),
        endpoint,
        keys: { p256dh: input.keys.p256dh, auth: input.keys.auth },
        createdAt: now(),
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
      }
      // One row per endpoint: the same device re-subscribing replaces its keys
      // instead of accumulating dead rows.
      loaded.subscriptions = loaded.subscriptions.filter(
        (item) => item.endpoint !== endpoint,
      )
      loaded.subscriptions.push(next)
      save()
      return { ...next, keys: { ...next.keys } }
    },
    unsubscribe(endpoint) {
      reload()
      let normalized: string
      try {
        normalized = validateEndpoint(endpoint.trim())
      } catch {
        return false
      }
      const before = loaded.subscriptions.length
      loaded.subscriptions = loaded.subscriptions.filter(
        (item) => item.endpoint !== normalized,
      )
      if (loaded.subscriptions.length === before) return false
      save()
      return true
    },
    async handle(input) {
      reload()
      const key = `${input.kind}:${input.requestID}`
      if (loaded.delivered.includes(key)) return
      // Mark synchronously, before any await: a duplicate bus event that
      // arrives while the first push is in flight must not send again.
      loaded.delivered.push(key)
      if (loaded.delivered.length > DELIVERED_LIMIT)
        loaded.delivered = loaded.delivered.slice(-DELIVERED_LIMIT)
      save()

      // readState() already filters invalid rows, but a row can still be
      // invalid here (state mutated in memory, or a file rewritten between
      // load and send). Refuse and prune before building the payload.
      const rejected = loaded.subscriptions.filter((item) => {
        try {
          validateEndpoint(item.endpoint)
          return false
        } catch {
          log.warn("dropping push subscription with an invalid endpoint", {
            endpoint: item.endpoint,
          })
          return true
        }
      })
      if (rejected.length > 0) {
        loaded.subscriptions = loaded.subscriptions.filter(
          (item) => !rejected.some((bad) => bad.endpoint === item.endpoint),
        )
        save()
      }

      const subscriptions = loaded.subscriptions.slice()
      if (subscriptions.length === 0) return

      const payload = Buffer.from(
        JSON.stringify(
          notificationPayload({
            kind: input.kind,
            sessionID: input.sessionID,
            requestID: input.requestID,
            title: titleOf(input.sessionID),
          }),
        ),
      )

      const gone: string[] = []
      await Promise.all(
        subscriptions.map(async (subscription) => {
          // Defence in depth: validate again immediately before the POST, so a
          // row that became invalid after the filter above is never fetched.
          try {
            validateEndpoint(subscription.endpoint)
          } catch {
            log.warn("refusing push to an invalid endpoint", {
              endpoint: subscription.endpoint,
            })
            gone.push(subscription.endpoint)
            return
          }
          try {
            const { body } = encryptPayload(payload, subscription.keys)
            const headers: Record<string, string> = {
              Authorization: vapidAuthorization(
                subscription.endpoint,
                loaded.vapid,
                Math.floor(now() / 1000),
                subject,
              ),
              "Content-Encoding": "aes128gcm",
              "Content-Type": "application/octet-stream",
              TTL: String(TTL_SECONDS),
              Urgency: "normal",
            }
            const result = await send({
              endpoint: subscription.endpoint,
              headers,
              body,
              kind: input.kind,
              requestID: input.requestID,
            })
            // RFC 8030: 404/410 mean the subscription is permanently gone.
            if (result.status === 404 || result.status === 410)
              gone.push(subscription.endpoint)
            else if (result.status < 200 || result.status >= 300)
              log.warn("push rejected", {
                endpoint: subscription.endpoint,
                status: result.status,
              })
          } catch (error) {
            log.warn("push failed", {
              endpoint: subscription.endpoint,
              err: error,
            })
          }
        }),
      )

      if (gone.length > 0) {
        loaded.subscriptions = loaded.subscriptions.filter(
          (item) => !gone.includes(item.endpoint),
        )
        save()
      }
    },
  }
}

const UNUSABLE_IDS = new Set(["undefined", "null"])

/**
 * A bus field is usable as a deep-link identifier only when it is a non-empty
 * string that is not a stringified absence. `GlobalBus` carries `payload: any`,
 * so this is the trust boundary: validating here means `handle()` — and the
 * dedupe ring it writes — never sees an event that would produce
 * `/sessions/undefined?request=undefined`.
 */
function usableID(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  if (UNUSABLE_IDS.has(trimmed)) return undefined
  return trimmed
}

const KIND_BY_EVENT = new Map<string, Kind>([
  [Permission.Event.Asked.type, "permission"],
  [Question.Event.Asked.type, "question"],
  [Suggestion.Event.Shown.type, "suggestion"],
])

/**
 * Subscribes one client to every bus publication in the process.
 *
 * `GlobalBus` is the process-wide mirror of `Bus.publish` and carries the
 * directory/project context plus the same payload. Listening here instead of on
 * an instance-scoped `Bus.Service` means a push still fires after a server
 * restart, before any HTTP client has connected, and across every project the
 * server hosts.
 */
export function startGlobal(client: Client): () => void {
  const listener = (event: GlobalEvent) => {
    try {
      const payload = event.payload
      if (!payload || typeof payload !== "object") return
      const kind = KIND_BY_EVENT.get(payload.type)
      if (!kind) return

      const properties = payload.properties ?? {}
      const sessionID = usableID(properties.sessionID)
      const requestID = usableID(properties.id)
      if (!sessionID || !requestID) {
        // Skip before `handle()`: no push, and no dedupe slot consumed, so a
        // later well-formed event for the same request still delivers.
        log.warn("skipping push event without a usable session or request id", {
          type: payload.type,
          sessionID: properties.sessionID,
          requestID: properties.id,
        })
        return
      }
      void client.handle({ kind, requestID, sessionID })
    } catch (error) {
      log.warn("webpush listener failed", { err: error })
    }
  }
  GlobalBus.on("event", listener)
  return () => GlobalBus.off("event", listener)
}

const started = new Set<string>()

/** One GlobalBus listener per state file, shared by bootstrap and the HTTP layer. */
function ensureGlobal(client: Client): void {
  if (started.has(client.file)) return
  started.add(client.file)
  startGlobal(client)
}

/**
 * Starts the process-wide subscriber once. Called from instance bootstrap, so a
 * server that restarts and never receives another HTTP request still delivers
 * pushes for subscriptions left on disk.
 */
export function init(options: Options = {}): void {
  // Nothing can be delivered until a device has enrolled, and enrollment is the
  // only thing that creates the state file. A pure TUI process therefore never
  // opens a listener or writes a VAPID key it will not use.
  if (!existsSync(stateFile(options))) return
  ensureGlobal(createClient(options))
}

export interface Interface {
  readonly file: string
  /** Starts this file's GlobalBus listener if bootstrap has not already. */
  readonly ensureStarted: () => void
  readonly vapidPublicKey: () => string
  readonly list: () => StoredSubscription[]
  readonly subscribe: (input: SubscriptionInput) => StoredSubscription
  readonly unsubscribe: (endpoint: string) => boolean
  readonly handle: (input: Notification) => Promise<void>
}

export class Service extends Context.Service<Service, Interface>()(
  "@nocowboy/WebPush",
) {}

export const layer = (options: Options = {}) =>
  Layer.sync(Service, () => {
    const client = createClient(options)
    return Service.of({
      file: client.file,
      ensureStarted: () => ensureGlobal(client),
      vapidPublicKey: client.vapidPublicKey,
      list: client.list,
      subscribe: client.subscribe,
      unsubscribe: client.unsubscribe,
      handle: client.handle,
    })
  })

export const defaultLayer = layer()

export const WebPush = {
  KINDS,
  Service,
  layer,
  defaultLayer,
  createClient,
  startGlobal,
  init,
  notificationPayload,
  encryptPayload,
  vapidAuthorization,
  generateVapidKeys,
}
