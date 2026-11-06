interface Emitter {
  on: (name: string, listener: () => void) => void
}

export function attach(emitter: Emitter): void {
  emitter.on("data", () => undefined)
}
