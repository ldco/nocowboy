import { describe, expect, test } from "bun:test"
import {
  createActionRegistry,
  describeAction,
  firstEnabledIndex,
  nextEnabledIndex,
  type ActionDescriptor,
} from "@/nocowboy/ui/action-registry"

function action(hint: string, extra: Partial<ActionDescriptor> = {}): ActionDescriptor {
  return { hint, run: () => {}, ...extra }
}

describe("action registry", () => {
  test("preserves registration order", () => {
    const registry = createActionRegistry()
    const first = registry.register(() => action("one"))
    const second = registry.register(() => action("two"))
    const third = registry.register(() => action("three"))

    expect(registry.ids()).toEqual([first, second, third])
    expect(registry.list().map((entry) => entry.action.hint)).toEqual(["one", "two", "three"])
  })

  test("unregister removes exactly one action", () => {
    const registry = createActionRegistry()
    const first = registry.register(() => action("one"))
    const second = registry.register(() => action("two"))

    registry.unregister(first)
    expect(registry.ids()).toEqual([second])
    registry.unregister(999)
    expect(registry.ids()).toEqual([second])
  })

  test("reads the latest descriptor, not a stale snapshot", () => {
    const registry = createActionRegistry()
    let enabled = false
    registry.register(() => action("later", { enabled }))
    enabled = true
    expect(registry.list()[0]!.action.enabled).toBe(true)
  })
})

describe("keyboard navigation", () => {
  const items = [
    { enabled: true },
    { enabled: false },
    { enabled: true },
    { enabled: true },
  ]

  test("skips disabled actions in both directions and wraps", () => {
    expect(nextEnabledIndex(items, 0, 1)).toBe(2)
    expect(nextEnabledIndex(items, 2, -1)).toBe(0)
    expect(nextEnabledIndex(items, 3, 1)).toBe(0)
    expect(nextEnabledIndex(items, 0, -1)).toBe(3)
  })

  test("returns -1 when every action is disabled", () => {
    expect(nextEnabledIndex([{ enabled: false }, { enabled: false }], 0, 1)).toBe(-1)
    expect(firstEnabledIndex([{ enabled: false }, { enabled: false }])).toBe(-1)
  })

  test("finds the first enabled action", () => {
    expect(firstEnabledIndex(items)).toBe(0)
    expect(firstEnabledIndex([{ enabled: false }, { enabled: true }])).toBe(1)
  })
})

describe("tooltip text", () => {
  test("includes a shortcut only when one exists", () => {
    expect(describeAction(action("Paste"))).toBe("Paste")
    expect(describeAction(action("Paste", { shortcut: "ctrl+v" }))).toBe("Paste (ctrl+v)")
  })
})
