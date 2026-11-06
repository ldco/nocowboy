interface Emitter {
  on: (name: string, listener: () => void) => void
  off: (name: string, listener: () => void) => void
}

export function attach(emitter: Emitter): void {
  const listener = () => undefined
  emitter.on("data", listener)
  emitter.off("data", listener)
}
