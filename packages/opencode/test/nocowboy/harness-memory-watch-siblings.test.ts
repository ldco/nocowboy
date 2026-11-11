/**
 * Sibling discovery for the share-return fix (ADR-014 review follow-up).
 *
 * A survivor must find the other instances' supervisors without counting
 * orphaned scopes: the rule is "the scope holds a process whose argv carries
 * `__harness_supervisor__`", the same rule the launcher uses to divide the pool.
 */
import { describe, expect, test } from "bun:test"
import { pickSiblingPids } from "@/nocowboy/harness/memory-watch"

const self = "/sys/fs/cgroup/x/harness.slice/run-self.scope"

describe("pickSiblingPids", () => {
  test("returns supervisors of other scopes only", () => {
    const pids = pickSiblingPids({
      selfScope: self,
      selfPid: 10,
      scopes: [
        { scope: self, pids: [10] },
        { scope: "/sys/fs/cgroup/x/harness.slice/run-a.scope", pids: [20, 21] },
        { scope: "/sys/fs/cgroup/x/harness.slice/run-b.scope", pids: [30] },
      ],
      readsSupervisor: (pid) => pid === 20 || pid === 30,
    })
    // 21 is a child inside a's scope, 10 is ourselves: neither is a neighbour.
    expect(pids).toEqual([20, 30])
  })

  test("ignores a scope with no supervisor (an orphan is not an instance)", () => {
    const pids = pickSiblingPids({
      selfScope: self,
      selfPid: 10,
      scopes: [{ scope: "/sys/fs/cgroup/x/harness.slice/run-orphan.scope", pids: [99] }],
      readsSupervisor: () => false,
    })
    expect(pids).toEqual([])
  })

  test("compares scopes by resolved path, not raw string", () => {
    const pids = pickSiblingPids({
      selfScope: "/sys/fs/cgroup/x/harness.slice/./run-self.scope",
      selfPid: 10,
      scopes: [{ scope: self, pids: [10] }],
      readsSupervisor: () => true,
    })
    expect(pids).toEqual([])
  })
})
