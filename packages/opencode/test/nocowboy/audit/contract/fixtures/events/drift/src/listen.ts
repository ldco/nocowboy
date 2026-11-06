import { SessionGhost } from "./events"

declare const Bus: { publish: (...args: unknown[]) => unknown; subscribe: (...args: unknown[]) => unknown }
declare const Instance: { current: unknown }

export function listen() {
  return Bus.subscribe(SessionGhost, () => {})
}
