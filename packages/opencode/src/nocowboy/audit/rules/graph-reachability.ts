/**
 * Reachability exceptions for the `graph/unreachable-symbols` rule.
 *
 * `ToolRegistry.register({ render() { … } })` hands the framework an
 * object-literal method: nothing calls `render` by name, so the call query
 * emits no edge to it and the components it renders have no exact path from an
 * entrypoint. Those symbols are live through dynamic dispatch, not dead code.
 *
 * An entry names one `path#symbol` and belongs here only when the symbol is
 * reachable without a static edge; a genuinely dead symbol must stay a finding.
 */
export const REACHABILITY_EXCEPTIONS: ReadonlySet<string> = new Set([
  // Rendered by the `render` method registered with ToolRegistry.register.
  "packages/ui/src/components/message-part/tools/shell.tsx#ShellSubmessage",
  // Rendered by the `render` method registered with ToolRegistry.register.
  "packages/ui/src/components/message-part/tools/web.tsx#ExaOutput",
])
