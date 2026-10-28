import type { SessionStatus } from "../api/types"

export default function StatusPill(props: { status: SessionStatus }) {
  const label = () => {
    switch (props.status.type) {
      case "busy":
        return "Working"
      case "retry":
        return "Retrying"
      case "offline":
        return "Offline"
      default:
        return "Idle"
    }
  }
  return (
    <span class="status-pill" data-status={props.status.type} aria-label={`Status: ${label()}`}>
      <span class="status-dot" aria-hidden="true" />
      {label()}
    </span>
  )
}
