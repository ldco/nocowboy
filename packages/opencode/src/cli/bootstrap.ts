import { InstanceRuntime } from "../project/instance-runtime"
import { context } from "../project/instance-context"

/**
 * Run `cb` with the project instance for `directory`.
 *
 * Exported publicly (`node.ts`), so it can run inside a host process that
 * already owns the directory — the TUI worker, a plugin host. It therefore may
 * only release an instance it created; disposing a reused one would cancel the
 * host's live sessions.
 */
export async function bootstrap<T>(directory: string, cb: () => Promise<T>) {
  const owned = await InstanceRuntime.loadOwned({ directory })
  try {
    return await context.provide(owned.ctx, cb)
  } finally {
    await InstanceRuntime.release(owned)
  }
}
