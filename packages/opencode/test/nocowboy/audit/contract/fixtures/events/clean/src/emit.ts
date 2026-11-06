import { SessionIdle } from "./events"

declare const Bus: { publish: (...args: unknown[]) => unknown; subscribe: (...args: unknown[]) => unknown }
declare const Instance: { current: unknown }

export function notify() {
  return Bus.publish(Instance.current, SessionIdle, {})
}
