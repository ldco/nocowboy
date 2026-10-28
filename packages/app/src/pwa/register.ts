/**
 * Registers the shell service worker. Kept free of DOM globals so the decision
 * table is unit-testable: pass the environment in, get a registration or
 * `undefined`.
 *
 * Registration is production-only (a dev server has no bundled `/sw.js` and a
 * worker would shadow hot reload) and is skipped when the service worker API is
 * unavailable — insecure origins and older browsers.
 */
export type PwaEnvironment = {
  readonly production: boolean
  readonly protocol: string
  readonly serviceWorker?: ServiceWorkerContainer | undefined
  readonly workerUrl?: string
}

export function shouldRegisterPwa(env: PwaEnvironment): boolean {
  if (!env.production) return false
  if (env.protocol !== "https:" && env.protocol !== "http:") return false
  return env.serviceWorker !== undefined
}

export async function registerPwa(env: PwaEnvironment): Promise<ServiceWorkerRegistration | undefined> {
  if (!shouldRegisterPwa(env)) return undefined
  try {
    return await env.serviceWorker!.register(env.workerUrl ?? "/sw.js", { scope: "/" })
  } catch (error) {
    // A failed registration must never break the app: it only loses offline launch.
    console.warn("NoCowboy: service worker registration failed", error)
    return undefined
  }
}
