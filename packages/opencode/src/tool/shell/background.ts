import type { Node } from "web-tree-sitter"

/**
 * Background work must be visible in the TUI.
 *
 * A process started through the shell tool with `&`, nohup and friends is
 * registered nowhere, so the human learns about the load only from a slow
 * machine. `background_process` is the one transport that renders
 * id/command/status in the sidebar, so these forms are refused before spawn.
 *
 * The check is AST-based on purpose: in the bash grammar `&` is an anonymous
 * node of type exactly "&", so `&&`, `>&`, quoted ampersands, heredocs and
 * sed regexes can never match. `systemd-run --scope` detaches the unit from
 * the session, so it counts as background even without `&`.
 *
 * Canon: .nocowboy/rules/long-run-output.md section 3a.
 */
const BACKGROUND = new Set(["nohup", "setsid", "disown"])
const PS_BACKGROUND = new Set(["start-process", "start-job"])

function commandName(node: Node): string | undefined {
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    if (child && (child.type === "command_name" || child.type === "command_name_expr")) return child.text
  }
  return
}

function reason(node: Node, ps: boolean): string | undefined {
  if (!ps && !node.isNamed && node.type === "&") return "a trailing `&`"
  if (node.type !== "command") return
  const name = commandName(node)
  if (!name) return
  if (ps) return PS_BACKGROUND.has(name.toLowerCase()) ? `\`${name}\`` : undefined
  if (BACKGROUND.has(name)) return `\`${name}\``
  if (name === "systemd-run" && /(^|\s)--scope(\s|$)/.test(node.text)) return "`systemd-run --scope`"
}

/** Why this command would start work outside the TUI's process registry. */
export function backgroundIntent(root: Node, ps: boolean): string | undefined {
  const stack: Node[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    const hit = reason(node, ps)
    if (hit) return hit
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i)
      if (child) stack.push(child)
    }
  }
  return
}

/** The refusal text: it must name the one transport that keeps work visible. */
export function backgroundRefusal(hit: string): string {
  return (
    `Background work is refused by the shell tool: ${hit} would leave the process outside the TUI's registry. ` +
    `Start it with the background_process tool instead - it shows id, command and status in the sidebar, ` +
    `so the human can see and stop it. Canon: .nocowboy/rules/long-run-output.md.`
  )
}
