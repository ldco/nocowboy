import { createContext, createSignal, onCleanup, onMount, useContext, type JSX } from "solid-js"
import { createControlPlane, type ControlPlane, type ControlSnapshot, type WakeOptions } from "./control-plane"

const DIRECTORY_STORAGE_KEY = "nocowboy-web-directory"

const ControlContext = createContext<ControlPlane>()

function storedDirectory(): string | undefined {
  try {
    return localStorage.getItem(DIRECTORY_STORAGE_KEY) ?? undefined
  } catch {
    return undefined
  }
}

/** Build-time configuration of the WoL sidecar (see docs/features/wake-on-lan-agent.md). */
function wakeFromEnv(): WakeOptions | undefined {
  const env = import.meta.env
  const url = env.VITE_WOL_AGENT_URL
  const token = env.VITE_WOL_AGENT_TOKEN
  if (!url || !token) return undefined
  return { url, token }
}

function rememberDirectory(directory: string | undefined) {
  try {
    if (directory) localStorage.setItem(DIRECTORY_STORAGE_KEY, directory)
    else localStorage.removeItem(DIRECTORY_STORAGE_KEY)
  } catch {
    // Private mode: the in-memory directory still works for this visit.
  }
}

export function ControlPlaneProvider(props: { children: JSX.Element }) {
  const control = createControlPlane({
    directory: storedDirectory(),
    onDirectoryChange: rememberDirectory,
    wake: wakeFromEnv(),
  })
  onCleanup(() => control.dispose())
  return <ControlContext.Provider value={control}>{props.children}</ControlContext.Provider>
}

export function useControl(): { control: ControlPlane; snapshot: () => ControlSnapshot } {
  const control = useContext(ControlContext)
  if (!control) throw new Error("useControl must be used inside <ControlPlaneProvider>")
  const [snapshot, setSnapshot] = createSignal(control.getSnapshot())
  onMount(() => {
    const unsubscribe = control.subscribe(() => setSnapshot(control.getSnapshot()))
    onCleanup(unsubscribe)
  })
  return { control, snapshot }
}
