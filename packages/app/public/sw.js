/**
 * NoCowboy service worker.
 *
 * This file is bundled by `script/build-sw.ts` into `dist/sw.js`, where the two
 * placeholders become the build version and the generated shell precache list
 * (derived from the built index.html). Registration happens in production only
 * — see `src/pwa/register.ts`.
 *
 * All policy lives in `src/pwa/cache-policy.ts`; the handler below is only the
 * wiring. Never add API routes or `/event` to the precache list: the build and
 * the test suite both reject it.
 */
import { createWorker } from "../src/pwa/worker"

createWorker(self, {
  version: "__SW_VERSION__",
  precache: __SW_PRECACHE__,
})
