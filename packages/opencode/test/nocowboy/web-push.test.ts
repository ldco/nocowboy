import { describe, expect, test } from "bun:test"
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
  type ECDH,
} from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Effect, Layer } from "effect"
import { Bus } from "../../src/bus"
import { Permission } from "../../src/permission"
import { PermissionID } from "../../src/permission/schema"
import { Question } from "../../src/question"
import { QuestionID } from "../../src/question/schema"
import { SessionID } from "../../src/session/schema"
import { Suggestion } from "../../src/nocowboy/suggestion"
import { WebPush, type PushRequest, type SubscriptionKeys } from "../../src/nocowboy/webpush"
import { TestInstance, tmpdir } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(Bus.layer))

const ENDPOINT_A = "https://push.example.test/send/device-a"
const ENDPOINT_B = "https://push.example.test/send/device-b"
const SESSION = SessionID.make("ses_webpush")
const OTHER_SESSION = SessionID.make("ses_webpush_other")

type Device = { endpoint: string; keys: SubscriptionKeys; private: ECDH }

function device(endpoint: string): Device {
  const ecdh = createECDH("prime256v1")
  ecdh.generateKeys()
  return {
    endpoint,
    keys: {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
    private: ecdh,
  }
}

/** Independent RFC 8291 decryption: the test does not trust the producer. */
function decrypt(body: Uint8Array, keys: SubscriptionKeys, privateKey: ECDH): { text: string; payload: any } {
  const raw = Buffer.from(body)
  const salt = raw.subarray(0, 16)
  const recordSize = raw.readUInt32BE(16)
  const idLength = raw.readUInt8(20)
  const ephemeralPublic = raw.subarray(21, 21 + idLength)
  const sealed = raw.subarray(21 + idLength)

  expect(recordSize).toBe(4096)
  expect(idLength).toBe(65)
  expect(ephemeralPublic[0]).toBe(0x04)

  const shared = privateKey.computeSecret(ephemeralPublic)
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    Buffer.from(keys.p256dh, "base64url"),
    ephemeralPublic,
  ])
  const prk = Buffer.from(hkdfSync("sha256", shared, Buffer.from(keys.auth, "base64url"), keyInfo, 32))
  const cek = Buffer.from(hkdfSync("sha256", prk, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16))
  const nonce = Buffer.from(hkdfSync("sha256", prk, salt, Buffer.from("Content-Encoding: nonce\0"), 12))

  const decipher = createDecipheriv("aes-128-gcm", cek, nonce)
  decipher.setAuthTag(sealed.subarray(sealed.length - 16))
  const plaintext = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()])
  expect(plaintext[plaintext.length - 1]).toBe(0x02)
  const text = plaintext.subarray(0, plaintext.length - 1).toString("utf8")
  return { text, payload: JSON.parse(text) }
}

function verifyVapid(request: PushRequest, publicKey: string, now = Math.floor(Date.now() / 1000)) {
  const header = request.headers.Authorization ?? ""
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(header)
  expect(match).not.toBeNull()
  const [, token, k] = match!
  expect(k).toBe(publicKey)
  const [encodedHeader, encodedClaims, encodedSignature] = token!.split(".")
  expect(JSON.parse(Buffer.from(encodedHeader!, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" })

  const raw = Buffer.from(k!, "base64url")
  const key = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  })
  const ok = verify(
    "sha256",
    Buffer.from(`${encodedHeader}.${encodedClaims}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(encodedSignature!, "base64url"),
  )
  expect(ok).toBe(true)

  const claims = JSON.parse(Buffer.from(encodedClaims!, "base64url").toString())
  expect(claims.aud).toBe(new URL(request.endpoint).origin)
  expect(claims.exp).toBeGreaterThan(now)
  expect(claims.sub).toContain("mailto:")
}

function permissionRequest(secret: string) {
  return {
    id: PermissionID.make("per_webpush_a"),
    sessionID: SESSION,
    permission: "bash",
    patterns: [secret],
    metadata: { command: secret, filepath: `/tmp/${secret}` },
    always: [],
  }
}

function questionRequest(secret: string) {
  return {
    id: QuestionID.make("que_webpush_a"),
    sessionID: SESSION,
    questions: [
      {
        question: `Deploy with ${secret}?`,
        header: "Deploy",
        options: [{ label: "Yes", description: secret }],
      },
    ],
  }
}

describe("web push", () => {
  it.instance(
    "stores a device subscription with endpoint and keys and survives a restart",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const file = path.join(directory, "webpush", "state.json")
        const firstDevice = device(ENDPOINT_A)

        const first = WebPush.createClient({
          file,
          send: async () => ({ status: 201 }),
          titleOf: () => "Restart-safe session",
        })
        const stored = first.subscribe({ endpoint: firstDevice.endpoint, keys: firstDevice.keys })
        expect(stored.endpoint).toBe(ENDPOINT_A)
        expect(stored.keys).toEqual(firstDevice.keys)

        const onDisk = JSON.parse(readFileSync(file, "utf8"))
        expect(onDisk.subscriptions).toHaveLength(1)
        expect(onDisk.subscriptions[0].endpoint).toBe(ENDPOINT_A)
        expect(onDisk.subscriptions[0].keys.p256dh).toBe(firstDevice.keys.p256dh)
        expect(onDisk.subscriptions[0].keys.auth).toBe(firstDevice.keys.auth)
        expect(onDisk.vapid.publicKey.length).toBeGreaterThan(0)
        expect(onDisk.vapid.privateKey.length).toBeGreaterThan(0)

        const sends: PushRequest[] = []
        // A brand-new client from the same directory: no shared memory at all.
        const restarted = WebPush.createClient({
          file,
          send: async (request) => {
            sends.push(request)
            return { status: 201 }
          },
          titleOf: () => "Restart-safe session",
        })
        expect(restarted.vapidPublicKey()).toBe(first.vapidPublicKey())
        expect(restarted.list()).toEqual([stored])

        yield* Effect.promise(() =>
          restarted.handle({ kind: "permission", requestID: "per_restart", sessionID: SESSION }),
        )

        expect(sends).toHaveLength(1)
        const decrypted = decrypt(sends[0]!.body, firstDevice.keys, firstDevice.private)
        expect(decrypted.payload.title).toBe("Restart-safe session")
        expect(decrypted.payload.kind).toBe("permission")
        verifyVapid(sends[0]!, restarted.vapidPublicKey())
      }),
  )

  it.instance(
    "permission.asked and question.asked each push at most once per request id",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const bus = yield* Bus.Service
        const target = device(ENDPOINT_A)
        const sends: PushRequest[] = []
        const client = WebPush.createClient({
          file: path.join(directory, "webpush.json"),
          send: async (request) => {
            sends.push(request)
            return { status: 201 }
          },
          titleOf: () => "Approval session",
        })
        client.subscribe({ endpoint: target.endpoint, keys: target.keys })

        const dispose = WebPush.startGlobal(client)
        try {
          const permission = { ...permissionRequest("safe"), id: PermissionID.make("per_webpush_once") }
          yield* bus.publish(Permission.Event.Asked, permission)
          yield* pollWithTimeout(
            Effect.sync(() => (sends.length >= 1 ? true : undefined)),
            "permission push was not sent",
          )

          // Same request id again: a repeated bus event must not push twice.
          yield* bus.publish(Permission.Event.Asked, permission)
          yield* Effect.sleep("50 millis")
          expect(sends).toHaveLength(1)

          const question = { ...questionRequest("safe"), id: QuestionID.make("que_webpush_once") }
          yield* bus.publish(Question.Event.Asked, question)
          yield* pollWithTimeout(
            Effect.sync(() => (sends.length >= 2 ? true : undefined)),
            "question push was not sent",
          )
          yield* bus.publish(Question.Event.Asked, question)
          yield* Effect.sleep("50 millis")

          expect(sends).toHaveLength(2)
          expect(sends[0]!.kind).toBe("permission")
          expect(sends[1]!.kind).toBe("question")
          expect(sends[0]!.requestID).toBe("per_webpush_once")
          expect(sends[1]!.requestID).toBe("que_webpush_once")
        } finally {
          dispose()
        }
      }),
  )

  it.instance(
    "skips events without a usable session or request id and still pushes a valid one",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const bus = yield* Bus.Service
        const file = path.join(directory, "webpush.json")
        const target = device(ENDPOINT_A)
        const sends: PushRequest[] = []
        const client = WebPush.createClient({
          file,
          send: async (request) => {
            sends.push(request)
            return { status: 201 }
          },
          titleOf: () => "Boundary session",
        })
        client.subscribe({ endpoint: target.endpoint, keys: target.keys })
        const dispose = WebPush.startGlobal(client)

        try {
          // A permission.asked-shaped event with no sessionID used to put the
          // literal `undefined` into the deep link (`/sessions/undefined`).
          yield* bus.publish(Permission.Event.Asked, {
            ...permissionRequest("safe"),
            id: PermissionID.make("per_missing_session"),
            sessionID: undefined,
          } as any)
          // A stringified absence is not an id either.
          yield* bus.publish(Permission.Event.Asked, {
            ...permissionRequest("safe"),
            id: PermissionID.make("per_stringified_session"),
            sessionID: "undefined",
          } as any)
          // A missing request id would deep-link to `?request=undefined`.
          yield* bus.publish(Permission.Event.Asked, {
            ...permissionRequest("safe"),
            id: undefined,
          } as any)

          // None of them may push, and none may consume a dedupe slot.
          yield* Effect.sleep("100 millis")
          expect(sends).toEqual([])
          expect(JSON.parse(readFileSync(file, "utf8")).delivered).toEqual([])

          // A well-formed event after the skipped ones still reaches the device.
          yield* bus.publish(Permission.Event.Asked, {
            ...permissionRequest("safe"),
            id: PermissionID.make("per_boundary_ok"),
          })
          yield* pollWithTimeout(
            Effect.sync(() => (sends.length >= 1 ? true : undefined)),
            "valid event after skipped ones did not push",
          )

          expect(sends).toHaveLength(1)
          expect(sends[0]!.requestID).toBe("per_boundary_ok")
          const payload = decrypt(sends[0]!.body, target.keys, target.private).payload
          expect(payload.url).toBe(`/sessions/${SESSION}?request=per_boundary_ok&kind=permission`)
          expect(JSON.parse(readFileSync(file, "utf8")).delivered).toEqual(["permission:per_boundary_ok"])
        } finally {
          dispose()
        }
      }),
  )

  it.instance(
    "tapping the notification deep-links to the exact session and request",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const bus = yield* Bus.Service
        const target = device(ENDPOINT_A)
        const sends: PushRequest[] = []
        const client = WebPush.createClient({
          file: path.join(directory, "webpush.json"),
          send: async (request) => {
            sends.push(request)
            return { status: 201 }
          },
          titleOf: () => "Fix the parser",
        })
        client.subscribe({ endpoint: target.endpoint, keys: target.keys })
        const dispose = WebPush.startGlobal(client)

        try {
          yield* bus.publish(Permission.Event.Asked, {
            ...permissionRequest("safe"),
            id: PermissionID.make("per_deeplink"),
            sessionID: OTHER_SESSION,
          })
          yield* pollWithTimeout(
            Effect.sync(() => (sends.length >= 1 ? true : undefined)),
            "deep-link push was not sent",
          )
          const payload = decrypt(sends[0]!.body, target.keys, target.private).payload
          expect(payload).toEqual({
            title: "Fix the parser",
            body: "Permission needed",
            kind: "permission",
            sessionID: OTHER_SESSION,
            requestID: "per_deeplink",
            url: `/sessions/${OTHER_SESSION}?request=per_deeplink&kind=permission`,
          })
        } finally {
          dispose()
        }
      }),
  )

  it.instance(
    "prunes 410 Gone endpoints and unsubscribe removes the device",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const file = path.join(directory, "webpush.json")
        const gone = device(ENDPOINT_A)
        const alive = device(ENDPOINT_B)
        let sends = 0
        const client = WebPush.createClient({
          file,
          titleOf: () => "Prune session",
          send: async (request) => {
            sends++
            return { status: request.endpoint === ENDPOINT_A ? 410 : 201 }
          },
        })
        client.subscribe({ endpoint: gone.endpoint, keys: gone.keys })
        client.subscribe({ endpoint: alive.endpoint, keys: alive.keys })

        yield* Effect.promise(() =>
          client.handle({ kind: "permission", requestID: "per_prune", sessionID: SESSION }),
        )

        expect(sends).toBe(2)
        expect(client.list().map((item) => item.endpoint)).toEqual([ENDPOINT_B])
        expect(JSON.parse(readFileSync(file, "utf8")).subscriptions.map((item: any) => item.endpoint)).toEqual([
          ENDPOINT_B,
        ])

        expect(client.unsubscribe(ENDPOINT_B)).toBe(true)
        expect(client.list()).toEqual([])
        expect(client.unsubscribe(ENDPOINT_B)).toBe(false)
        expect(JSON.parse(readFileSync(file, "utf8")).subscriptions).toEqual([])
      }),
  )

  it.instance(
    "never puts prompt text, file names or diffs in the payload bytes",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const bus = yield* Bus.Service
        const secret = "OPERATION-NIGHTJAR-SECRET-9f3a"
        const target = device(ENDPOINT_A)
        const sends: PushRequest[] = []
        const client = WebPush.createClient({
          file: path.join(directory, "webpush.json"),
          send: async (request) => {
            sends.push(request)
            return { status: 201 }
          },
          titleOf: () => "Safe session title",
        })
        client.subscribe({ endpoint: target.endpoint, keys: target.keys })
        const dispose = WebPush.startGlobal(client)

        try {
          yield* bus.publish(Permission.Event.Asked, permissionRequest(secret))
          yield* bus.publish(Question.Event.Asked, questionRequest(secret))
          yield* bus.publish(Suggestion.Event.Shown, {
            id: "sug_webpush_secret" as any,
            sessionID: SESSION,
            text: `Apply ${secret} now`,
            actions: [{ label: "Apply", prompt: `do ${secret}` }],
          })
          yield* pollWithTimeout(
            Effect.sync(() => (sends.length >= 3 ? true : undefined)),
            "not all secret-bearing events produced a push",
          )
        } finally {
          dispose()
        }

        expect(sends).toHaveLength(3)
        for (const request of sends) {
          const { text, payload } = decrypt(request.body, target.keys, target.private)
          expect(text).not.toContain(secret)
          expect(Buffer.from(request.body).toString("latin1")).not.toContain(secret)
          expect(Buffer.from(request.body).includes(Buffer.from(secret))).toBe(false)
          expect(Object.keys(payload).sort()).toEqual(
            ["body", "kind", "requestID", "sessionID", "title", "url"].sort(),
          )
          expect(payload.title).toBe("Safe session title")
          expect(payload.body).not.toContain(secret)
        }
        expect(sends.map((request) => request.kind)).toEqual(["permission", "question", "suggestion"])
      }),
  )

  test("separate clients sharing a directory adopt the same VAPID key", async () => {
    const dir = await tmpdir()
    try {
      const file = path.join(dir.path, "webpush.json")
      const subscriber = WebPush.createClient({ file, send: async () => ({ status: 201 }), titleOf: () => "Shared" })
      const http = WebPush.createClient({ file, send: async () => ({ status: 201 }), titleOf: () => "Shared" })

      // The process-wide subscriber is usually first: persisting a notification
      // writes its VAPID key before any browser asks for one.
      await subscriber.handle({ kind: "permission", requestID: "per_shared", sessionID: SESSION })
      expect(http.vapidPublicKey()).toBe(subscriber.vapidPublicKey())

      const target = device(ENDPOINT_A)
      http.subscribe({ endpoint: target.endpoint, keys: target.keys })
      const sends: PushRequest[] = []
      const sender = WebPush.createClient({
        file,
        send: async (request) => {
          sends.push(request)
          return { status: 201 }
        },
        titleOf: () => "Shared",
      })
      await sender.handle({ kind: "question", requestID: "que_shared", sessionID: SESSION })
      expect(sends).toHaveLength(1)
      // The sender signs with the key the browser used at subscribe time.
      verifyVapid(sends[0]!, http.vapidPublicKey())
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  })

  test("push endpoints must be https except loopback development", async () => {
    const dir = await tmpdir()
    try {
      const client = WebPush.createClient({
        file: path.join(dir.path, "webpush.json"),
        send: async () => ({ status: 201 }),
        titleOf: () => "Endpoint validation",
      })
      const keys = device(ENDPOINT_A).keys

      // Real push services are HTTPS.
      expect(client.subscribe({ endpoint: ENDPOINT_A, keys }).endpoint).toBe(ENDPOINT_A)

      // A plain-http external host would let an authenticated client turn the
      // server into a POST proxy for internal services.
      expect(() => client.subscribe({ endpoint: "http://example.com/push", keys })).toThrow(
        /plain http is only allowed on localhost, 127\.0\.0\.1 or \[::1\]/,
      )

      // Loopback is the deliberate dev exception.
      expect(client.subscribe({ endpoint: "http://127.0.0.1:8080/push", keys }).endpoint).toBe(
        "http://127.0.0.1:8080/push",
      )
      expect(client.subscribe({ endpoint: "http://localhost:8080/dev", keys }).endpoint).toBe(
        "http://localhost:8080/dev",
      )
      expect(client.list().map((item) => item.endpoint).sort()).toEqual(
        [ENDPOINT_A, "http://127.0.0.1:8080/push", "http://localhost:8080/dev"].sort(),
      )
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  })

  test("a stored non-https endpoint is never POSTed and is pruned", async () => {
    const dir = await tmpdir()
    try {
      const file = path.join(dir.path, "webpush.json")
      const valid = device(ENDPOINT_A)
      const residueKeys = device(ENDPOINT_B).keys

      // Seed a genuine state file: real VAPID key and a legitimate HTTPS row.
      const seeder = WebPush.createClient({
        file,
        send: async () => ({ status: 201 }),
        titleOf: () => "Stored state",
      })
      seeder.subscribe({ endpoint: ENDPOINT_A, keys: valid.keys })

      // Simulate pre-fix residue (or a hand-edited file): a loopback-external
      // http endpoint pointing at the cloud metadata service. subscribe() would
      // reject it, so it can only get here by editing the JSON directly.
      const onDisk = JSON.parse(readFileSync(file, "utf8"))
      onDisk.subscriptions.push({
        id: "wp_metadata_residue",
        endpoint: "http://169.254.169.254/latest/meta-data/iam/security-credentials/",
        keys: residueKeys,
        createdAt: Date.now(),
      })
      writeFileSync(file, JSON.stringify(onDisk, null, 2))

      const sends: PushRequest[] = []
      // A brand-new client, built from the poisoned file, is what a server
      // restart sees. Loading must drop the invalid row.
      const client = WebPush.createClient({
        file,
        send: async (request) => {
          sends.push(request)
          return { status: 201 }
        },
        titleOf: () => "Stored state",
      })
      expect(client.list().map((item) => item.endpoint)).toEqual([ENDPOINT_A])

      await client.handle({ kind: "permission", requestID: "per_residue", sessionID: SESSION })

      expect(sends.map((request) => request.endpoint)).toEqual([ENDPOINT_A])
      expect(sends.some((request) => request.endpoint.includes("169.254.169.254"))).toBe(false)
      expect(client.list().map((item) => item.endpoint)).toEqual([ENDPOINT_A])
      expect(
        JSON.parse(readFileSync(file, "utf8")).subscriptions.map((item: any) => item.endpoint),
      ).toEqual([ENDPOINT_A])
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  })

  test("a stored invalid endpoint alone sends nothing and leaves no row", async () => {
    const dir = await tmpdir()
    try {
      const file = path.join(dir.path, "webpush.json")
      const residue = device(ENDPOINT_A)

      const seeder = WebPush.createClient({
        file,
        send: async () => ({ status: 201 }),
        titleOf: () => "Only residue",
      })
      seeder.subscribe({ endpoint: ENDPOINT_A, keys: residue.keys })
      const onDisk = JSON.parse(readFileSync(file, "utf8"))
      onDisk.subscriptions = [
        {
          id: "wp_metadata_only",
          endpoint: "http://169.254.169.254/latest/meta-data/",
          keys: residue.keys,
          createdAt: Date.now(),
        },
      ]
      writeFileSync(file, JSON.stringify(onDisk, null, 2))

      const sends: PushRequest[] = []
      const client = WebPush.createClient({
        file,
        send: async (request) => {
          sends.push(request)
          return { status: 201 }
        },
        titleOf: () => "Only residue",
      })

      await client.handle({ kind: "permission", requestID: "per_residue_only", sessionID: SESSION })

      expect(sends).toEqual([])
      expect(client.list()).toEqual([])
      expect(JSON.parse(readFileSync(file, "utf8")).subscriptions).toEqual([])
    } finally {
      await dir[Symbol.asyncDispose]()
    }
  })

  test("aes128gcm encryption is a deterministic vector and VAPID is real ES256", () => {
    const target = device(ENDPOINT_A)
    const ephemeral = createECDH("prime256v1")
    const scalar = Buffer.alloc(32)
    scalar[31] = 7
    ephemeral.setPrivateKey(scalar)
    const salt = Buffer.alloc(16, 1)
    const payload = Buffer.from(JSON.stringify({ hello: "world" }))

    const first = WebPush.encryptPayload(payload, target.keys, { salt, ecdh: ephemeral })
    const second = WebPush.encryptPayload(payload, target.keys, { salt, ecdh: ephemeral })
    expect(Buffer.from(first.body).toString("hex")).toBe(Buffer.from(second.body).toString("hex"))
    expect(decrypt(first.body, target.keys, target.private).payload).toEqual({ hello: "world" })

    const keys = WebPush.generateVapidKeys()
    const authorization = WebPush.vapidAuthorization(ENDPOINT_A, keys, 1_700_000_000)
    const fake = {
      endpoint: ENDPOINT_A,
      headers: { Authorization: authorization },
      body: first.body,
      kind: "permission" as const,
      requestID: "per_vector",
    }
    verifyVapid(fake, keys.publicKey, 1_700_000_000)
  })
})
