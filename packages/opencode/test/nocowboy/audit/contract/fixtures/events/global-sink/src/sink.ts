declare const Bus: { subscribeAll: (callback: (event: unknown) => unknown) => unknown }

export function forward() {
  return Bus.subscribeAll((event: unknown) => event)
}
