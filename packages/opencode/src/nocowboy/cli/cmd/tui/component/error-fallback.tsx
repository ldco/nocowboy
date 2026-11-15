import type { JSX } from "solid-js"
import { ErrorComponent } from "./error-component"

/**
 * Binds the exit handlers once and returns the \`ErrorBoundary\` fallback renderer.
 *
 * The provider that owns the boundary passes the result straight to the \`fallback\`
 * prop: the renderer keeps the error screen wiring out of that component, which is
 * already at the structure gate's function-length baseline.
 */
export function createErrorFallback(props: {
  mode?: "dark" | "light"
  onExit: () => Promise<void>
  onBeforeExit?: () => Promise<void>
}): (error: Error, reset: () => void) => JSX.Element {
  return (error, reset) => (
    <ErrorComponent
      error={error}
      reset={reset}
      onBeforeExit={props.onBeforeExit}
      onExit={props.onExit}
      mode={props.mode}
    />
  )
}
