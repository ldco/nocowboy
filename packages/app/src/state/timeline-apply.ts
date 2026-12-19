import type { PartView, TimelineMessage } from "./timeline-types"
import { MAX_SEEN_DELTAS } from "./timeline-window"

/** Registers a delta bus id; false when it was already applied. */
export function rememberTimelineDelta(seen: Set<string>, order: string[], key: string): boolean {
  if (seen.has(key)) return false
  seen.add(key)
  order.push(key)
  if (order.length > MAX_SEEN_DELTAS) {
    const oldest = order.shift()
    if (oldest !== undefined) seen.delete(oldest)
  }
  return true
}

/** Removes a part from the store, the snapshot view and every message. */
export function dropTimelinePart(
  parts: Map<string, PartView>,
  view: Record<string, PartView>,
  messages: TimelineMessage[],
  partID: string,
): void {
  parts.delete(partID)
  delete view[partID]
  for (const message of messages) message.partIDs = message.partIDs.filter((id) => id !== partID)
}
