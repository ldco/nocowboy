import { Global } from "@nocowboy/core/global"
import { Filesystem } from "@/util/filesystem"
import { Flock } from "@nocowboy/core/util/flock"
import { rename, rm, mkdir } from "fs/promises"
import { createSignal, type Setter } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { createSimpleContext } from "./helper"
import path from "path"

export const { use: useKV, provider: KVProvider } = createSimpleContext({
  name: "KV",
  init: () => {
    const [ready, setReady] = createSignal(false)
    const [store, setStore] = createStore<Record<string, any>>()
    const filePath = path.join(Global.Path.state, "kv.json")
    const lock = `tui-kv:${filePath}`
    // Queue same-process writes so rapid updates persist in order.
    let write = Promise.resolve()

    // Write to a temp file first so kv.json is only replaced once the JSON is complete, avoiding partial writes if shutdown interrupts persistence.
    function writeSnapshot(snapshot: Record<string, any>) {
      const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
      return Filesystem.writeJson(tempPath, snapshot)
        .then(() => rename(tempPath, filePath))
        .catch(async (error) => {
          await rm(tempPath, { force: true }).catch(() => undefined)
          throw error
        })
    }

    // Create the state directory before taking the lock: on a fresh install the
    // lock path does not exist yet, and an unawaited mkdir races with the lock.
    // Tests may also set a tmpdir that is cleaned up before the read completes.
    const stateDir = mkdir(Global.Path.state, { recursive: true }).catch(() => {})

    // Read under the same lock used for writes because kv.json is shared across processes.
    stateDir
      .then(() => Flock.withLock(lock, () => Filesystem.readJson<Record<string, any>>(filePath)))
      .then((x) => {
        setStore(x)
      })
      .catch((error) => {
        // A missing state file is the normal first run, not an error: a fresh
        // install (and every isolated test) starts with no kv.json.
        if ((error as { code?: string } | undefined)?.code === "ENOENT") {
          setStore({})
          return
        }
        console.error("Failed to read KV state", { filePath, error })
      })
      .finally(() => {
        try { setReady(true) } catch { /* signal readiness regardless */ }
      })

    const result = {
      get ready() {
        return ready()
      },
      get store() {
        return store
      },
      signal<T>(name: string, defaultValue: T) {
        if (store[name] === undefined) setStore(name, defaultValue)
        return [
          function () {
            return result.get(name)
          },
          function setter(next: Setter<T>) {
            result.set(name, next)
          },
        ] as const
      },
      get(key: string, defaultValue?: any) {
        return store[key] ?? defaultValue
      },
      set(key: string, value: any) {
        setStore(key, value)
        const snapshot = structuredClone(unwrap(store))
        write = write
          .then(() => Flock.withLock(lock, () => writeSnapshot(snapshot)))
          .catch((error) => {
            console.error("Failed to write KV state", { filePath, error })
          })
      },
    }
    return result
  },
})
