import { createContext, createSignal, onCleanup, onMount, useContext, type JSX } from "solid-js"
import { createControlPlane, type ControlPlane, type ControlSnapshot } from "./control-plane"

const DIRECTORY_STORAGE_KEY = "nocowboy-web-directory"

const ControlContext = createContext<ControlPlane>()

function storedDirectory(): string | undefined {
  try {
    return localStorage.getItem(DIRECTORY_STORAGE_KEY) ?? undefined
  } catch {
    return undefined
  }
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
