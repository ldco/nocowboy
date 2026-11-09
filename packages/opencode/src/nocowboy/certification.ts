//
// Certification contract for `done`.
//
// NUTAUSIK is an optional, separate process (ADR-004). When it is down the
// harness keeps working — that soft degradation stays. What must NOT happen is
// the degradation being read as a successful certification: the QG-0/QG-2
// gates live on that server, so "the gate did not run" would otherwise equal
// "the gate passed".
//
// This module is the one place that decides whether a task may be certified
// `done`, and the one place that renders the observed memory status into the
// system prompt. It is pure: it takes the observed status plus two facts the
// caller must supply (an explicit manual override, recorded AC evidence) and
// answers allowed/blocked with a reason that names what did not happen.
//

import { gatesRunnable, type MemoryStatus } from "./memory-adapter"

/** How a `done` was certified. `unchecked` means nothing ran — never a pass. */
export type CertificationState = "gates" | "degraded" | "manual" | "blocked"

export interface CertificationInput {
  /** Last observed availability of the memory/gate endpoint. */
  memoryStatus: MemoryStatus
  /** The caller explicitly overrides the gate: `ac_verified: true`. */
  acVerified: boolean
  /** Recorded AC evidence exists for the task (`nutausik_ac_evidence_log`). */
  evidence: boolean
}

export interface CertificationDecision {
  allowed: boolean
  state: CertificationState
  /** Present for every non-`gates` decision: states what did or did not run. */
  reason?: string
}

export namespace Certification {
  /**
   * Decide whether `done` may be recorded.
   *
   * - `available`   — the gates ran; behavior unchanged.
   * - `degraded`    — the server answered but a call failed; certification is
   *                   allowed and the outcome must say `degraded`.
   * - `unavailable` — no gate ran. Blocked unless an explicit manual
   *                   `ac_verified` is backed by recorded AC evidence.
   */
  export function decide(input: CertificationInput): CertificationDecision {
    const { memoryStatus, acVerified, evidence } = input

    if (!gatesRunnable(memoryStatus)) {
      if (acVerified && evidence) {
        return {
          allowed: true,
          state: "manual",
          reason:
            "memory endpoint unavailable: no certification gate ran; completed by explicit ac_verified with recorded AC evidence (manual, unchecked)",
        }
      }
      return { allowed: false, state: "blocked", reason: refusal(input) }
    }

    if (memoryStatus === "degraded") {
      return {
        allowed: true,
        state: "degraded",
        reason:
          "memory endpoint degraded: at least one memory/gate call failed; report the result as degraded, not as a clean pass",
      }
    }

    return { allowed: true, state: "gates" }
  }

  /** The blocking text shown when certification is refused. */
  export function refusal(input: CertificationInput): string {
    const missing: string[] = []
    if (!input.acVerified) missing.push("an explicit manual override: complete with `ac_verified: true`")
    if (!input.evidence)
      missing.push("recorded AC evidence: pass the command and its output through complete_task's `evidence` argument, or log it with `nutausik_ac_evidence_log` while the server is reachable")
    return [
      "CERTIFICATION BLOCKED: NUTAUSIK memory endpoint is " + input.memoryStatus + ".",
      "No certification gate (QG-0/QG-2, memory, handoff, coherence) ran. A gate that did not run is NOT a gate that passed.",
      missing.length
        ? ["To certify `done` manually you need:", ...missing.map((item) => "  - " + item)].join("\n")
        : "",
      "Otherwise start the memory server and retry; the outcome must be reported as `degraded`/`unchecked`, never as passed.",
    ]
      .filter(Boolean)
      .join("\n")
  }

  /**
   * The block injected into the system prompt when the endpoint is not
   * available. An available endpoint returns nothing: a run whose gates did run
   * keeps the exact prompt it had before this contract existed.
   */
  export function promptBlock(status: MemoryStatus): string {
    if (status === "available") return ""

    if (status === "degraded") {
      return [
        "<memory_status>",
        "NUTAUSIK memory: degraded",
        "The memory endpoint answered, but at least one memory/gate call failed.",
        "Memory, handoff and coherence context may be partial; certification results may be incomplete.",
        "State `degraded` in the outcome instead of claiming a clean pass.",
        "</memory_status>",
      ].join("\n")
    }

    return [
      "<memory_status>",
      "NUTAUSIK memory: unavailable",
      "Memory block, handoff and coherence context are NOT injected in this session.",
      "No certification gate (QG-0/QG-2, memory, handoff, coherence) ran.",
      "A gate that did not run is NOT a gate that passed.",
      "`done` certification is BLOCKED while this status is `unavailable`, unless you complete with an explicit",
      "manual `ac_verified: true` AND recorded AC evidence (`nutausik_ac_evidence_log`); the outcome must then be",
      "reported as `manual`/`unchecked`, never as a passed gate.",
      "Do not claim that QG-0/QG-2, memory, handoff or coherence checks passed.",
      "</memory_status>",
    ].join("\n")
  }
}
