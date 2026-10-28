/**
 * Device-side Web Push enrollment.
 *
 * The server never sees a prompt: it only stores this device's endpoint and
 * encryption keys, then sends generic "approval needed" notifications. This
 * module is the only place that talks to `PushManager`; it is deliberately
 * environment-injected so the flow can be driven in tests without a browser.
 */
import type { ApiClient } from "../api/client"

export type PushEnvironment = {
  readonly serviceWorker: Pick<ServiceWorkerContainer, "ready">
  readonly notification: {
    readonly permission: NotificationPermission
    requestPermission(): Promise<NotificationPermission>
  }
}

/** Base64url VAPID key to the `applicationServerKey` format PushManager expects. */
export function urlBase64ToUint8Array(value: string): Uint8Array {
  const padding = "=".repeat((4 - (value.length % 4)) % 4)
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/")
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function browserPushEnvironment(): PushEnvironment | undefined {
  // The worker is registered in production only (see `register.ts`), and
  // `serviceWorker.ready` would wait forever in a dev session.
  if (!import.meta.env.PROD) return undefined
  if (typeof navigator === "undefined" || typeof Notification === "undefined") return undefined
  if (!("serviceWorker" in navigator) || !navigator.serviceWorker) return undefined
  return { serviceWorker: navigator.serviceWorker, notification: Notification }
}

export async function isPushEnabled(env: PushEnvironment): Promise<boolean> {
  const registration = await env.serviceWorker.ready
  if (!registration.pushManager) return false
  return Boolean(await registration.pushManager.getSubscription())
}

/**
 * Asks for notification permission, subscribes this device and stores the
 * subscription on the server. Re-running it replaces the endpoint's keys, so a
 * stale subscription cannot accumulate.
 */
export async function enablePush(input: { api: ApiClient; env: PushEnvironment }): Promise<PushSubscription> {
  const permission =
    input.env.notification.permission === "default"
      ? await input.env.notification.requestPermission()
      : input.env.notification.permission
  if (permission !== "granted") throw new Error("Notification permission was not granted")

  const registration = await input.env.serviceWorker.ready
  if (!registration.pushManager) throw new Error("This browser does not support Web Push")

  const { publicKey } = await input.api.vapidPublicKey()
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
  })

  const json = subscription.toJSON()
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    await subscription.unsubscribe()
    throw new Error("The push service returned an incomplete subscription")
  }
  await input.api.subscribePush({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    ...(typeof navigator !== "undefined" && navigator.userAgent ? { userAgent: navigator.userAgent.slice(0, 256) } : {}),
  })
  return subscription
}

/** Removes the server row first, then the browser subscription. */
export async function disablePush(input: { api: ApiClient; env: PushEnvironment }): Promise<void> {
  const registration = await input.env.serviceWorker.ready
  if (!registration.pushManager) return
  const subscription = await registration.pushManager.getSubscription()
  if (!subscription) return
  await input.api.unsubscribePush(subscription.endpoint)
  await subscription.unsubscribe()
}
