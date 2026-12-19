/**
 * Strongly connected components and cycle evidence for the import graph.
 *
 * Iterative Kosaraju: deterministic order, no recursion limit. Split from
 * `graph.ts` so the graph rules stay within the structure budget.
 */

function finishOrder(nodes: readonly string[], adjacency: ReadonlyMap<string, readonly string[]>): string[] {
  const visited = new Set<string>()
  const order: string[] = []
  for (const start of nodes) {
    if (visited.has(start)) continue
    const stack: Array<{ node: string; index: number }> = [{ node: start, index: 0 }]
    visited.add(start)
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      if (!top) break
      const targets = adjacency.get(top.node) ?? []
      const next = targets[top.index]
      if (next !== undefined) {
        top.index += 1
        if (!visited.has(next)) {
          visited.add(next)
          stack.push({ node: next, index: 0 })
        }
      } else {
        order.push(top.node)
        stack.pop()
      }
    }
  }
  return order
}

function reverseAdjacency(adjacency: ReadonlyMap<string, readonly string[]>): Map<string, string[]> {
  const reverse = new Map<string, string[]>()
  for (const [from, targets] of adjacency) {
    for (const to of targets) {
      const list = reverse.get(to)
      if (list) list.push(from)
      else reverse.set(to, [from])
    }
  }
  return reverse
}

function collectComponent(
  start: string,
  reverse: ReadonlyMap<string, readonly string[]>,
  seen: Set<string>,
): string[] {
  const component: string[] = []
  const stack = [start]
  seen.add(start)
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    component.push(node)
    for (const previous of reverse.get(node) ?? []) {
      if (seen.has(previous)) continue
      seen.add(previous)
      stack.push(previous)
    }
  }
  return component.sort()
}

/** Tarjan-free SCC via iterative Kosaraju: deterministic and stack-safe. */
export function stronglyConnected(
  nodes: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const order = finishOrder(nodes, adjacency)
  const reverse = reverseAdjacency(adjacency)
  const seen = new Set<string>()
  const components: string[][] = []
  for (let i = order.length - 1; i >= 0; i--) {
    const start = order[i]
    if (!start || seen.has(start)) continue
    components.push(collectComponent(start, reverse, seen))
  }
  return components
}

/** A concrete cycle inside one SCC, for evidence. */
export function cyclePath(
  start: string,
  members: ReadonlySet<string>,
  adjacency: ReadonlyMap<string, readonly string[]>,
): string[] {
  const parents = new Map<string, string>()
  const seen = new Set([start])
  const queue = [start]
  while (queue.length > 0) {
    const node = queue.shift()
    if (!node) continue
    for (const target of adjacency.get(node) ?? []) {
      if (!members.has(target)) continue
      if (target === start) {
        const path = [start]
        const reversed: string[] = []
        let current = node
        while (current !== start) {
          reversed.push(current)
          current = parents.get(current) ?? start
        }
        path.push(...reversed.reverse(), start)
        return path
      }
      if (seen.has(target)) continue
      seen.add(target)
      parents.set(target, node)
      queue.push(target)
    }
  }
  return [start]
}
