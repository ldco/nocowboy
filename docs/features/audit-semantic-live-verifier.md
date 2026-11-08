# Live adversarial verifier

> Roadmap id: `audit-semantic-live-verifier` — status is tracked in `docs/roadmap.json`.

## Description

`audit verify` used to require `--attestations <file>`: verification only merged
verdicts produced outside the process. This stage closes the loop. Without an
attestation file the command now runs a **separate agent on a separate model**
over each hypothesis finding, runs the finding's guarded repro, and decides
`confirmed` or `rejected` itself. The attestation file remains as the
manual/offline path.

The live verifier is still the adversarial half of the audit, not a second
detector: it only consumes `AuditFinding` hypotheses, and a finding reaches the
main report only through the existing proof chain (verifier evidence + a
completed read-only repro, or a witnessed manual attestation). A model's word is
never proof.

## Flow

1. `runVerify` reads the findings payload. With `--attestations` it keeps the
   old merge path; without it, it builds a live runner.
2. The detector identity is resolved — `deps.detector`/`--detector`, then the
   findings envelope `detector`, then `audit.semantic.model`. Without one the
   command refuses to guess, because independence cannot be proven.
3. `resolveVerifierConfig` asserts that the verifier agent **and** model differ
   from the detector's and that the permission set is read-only.
4. `verifyFinding` runs the finding's repro through the guarded
   `createReproRunner` (shell-free, denylist, hard timeout, tree fingerprint).
5. `createLiveVerifierRunner` renders the verifier prompt, calls the injected
   `VerifierTransport` with a hard per-finding timeout and bounded retries, and
   parses the answer at the trust boundary.
6. A confirmation needs verifier evidence **and** a completed repro. A
   timeout, a changed tree, an empty evidence list or no repro rejects the
   finding. A transport failure after the last retry marks it `unverified` (the
   run continues; precision is not corrupted).
7. `verifyFindings` prints the confirmed-only report, the rejected section and
   precision.

## Config (`nocowboy.json`)

```json
{
  "audit": {
    "verify": {
      "agent": "reviewer",
      "model": "moonshotai/kimi-k3",
      "permissions": [
        { "permission": "read", "pattern": "*", "action": "allow" },
        { "permission": "bash", "pattern": "*", "action": "allow" },
        { "permission": "bash", "pattern": "git push*", "action": "deny" },
        { "permission": "edit", "pattern": "*", "action": "deny" }
      ],
      "allow_repro": true,
      "repro_timeout_ms": 120000,
      "timeout_ms": 120000,
      "retries": 1
    }
  }
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `agent` | `reviewer` | Agent whose model/options back the live verifier; must differ from the detector agent. |
| `model` | `moonshotai/kimi-k3` | `provider/model` of the live verifier; must differ from the detector model. |
| `permissions` | shipped `verifierPermission()` | Optional verifier ruleset. It is validated to stay read-only: `edit` and every mutating command must be denied, `read` and a repro-capable `bash` must be allowed. A writable set is refused, so configuration can tighten the verifier but never grant writes. |
| `allow_repro` | `true` | Whether the CLI actually runs a repro (the contract always allows it, so a repro-capable verifier stays valid). |
| `repro_timeout_ms` | `120000` | Hard per-repro timeout, capped at `600000`. |
| `timeout_ms` | `120000` | Hard per-finding deadline for one verifier model call, capped at `600000`. |
| `retries` | `1` | Retries after a failed verifier call, capped at `10`. |

Invalid values fail the command with `invalid audit verifier configuration`;
nothing is silently clamped.

The default permission policy is the shipped read-only `verifierPermission`
(read allowed, bash allowed except the mutation denylist, edit denied). A
configured `permissions` ruleset replaces it, but `resolveVerifierConfig` applies
the same structural validation to it, so a global YOLO/user override or a
careless config cannot turn the verifier into a writer. The live transport is
tool-less on top of that: the verifier can only produce text, and the only
process it can influence is the CLI-run, guarded repro.

## CLI

```bash
# live path — no attestation file
nocowboy audit verify --input findings.json \
  --detector audit-semantic:deepseek/deepseek-v4-flash [--json] [--no-repro]

# offline/manual path — unchanged
nocowboy audit verify --input findings.json --attestations verdicts.json [--json]
```

The findings payload may declare the detector identity when the file is
produced out of band:

```json
{
  "detector": { "agent": "audit-semantic", "model": "deepseek/deepseek-v4-flash" },
  "findings": [ /* AuditFinding[] */ ]
}
```

`--detector` is the compact `<agent>:<provider/model>` form. When neither the
flag nor the envelope is present, `audit.semantic.model` is used with the
`audit-semantic` detector agent. If none of these exist, the command exits 1
with a diagnostic instead of guessing independence.

## Trust boundary and proof chain

`parseVerifierDecision` accepts only a JSON object with `verdict` in
`{confirmed, rejected}` and a string `evidence` array. A malformed answer is a
`VerifierResponseError`, so the finding stays `unverified` — it is never turned
into a verdict. Any `attestation` field in a model answer is ignored: a model
cannot be a human witness, so the manual witness/timestamp path is reachable
only through an attestation file.

The orchestrator enforces the rest:

- confirmed + empty evidence → rejected ("the verifier confirmed without evidence");
- confirmed + repro `timed-out`/`blocked`/`spawn-error`/absent and no manual attestation → rejected;
- repro `write-violation` → rejected before the model is consulted;
- transport error after the last retry → `unverified`.

Rejected findings are rendered in their own section and never appear in the main
confirmed-only report. `precision = confirmed / (confirmed + rejected)`; the
unverified findings are excluded from the denominator (and precision is `n/a`
when nothing was decided).

## Modules

| File | Responsibility |
| --- | --- |
| `packages/opencode/src/nocowboy/audit/verify/live.ts` | `VerifierTransport` seam, prompt, trust-boundary answer parsing, timeout/retry runner, the real provider transport. |
| `packages/opencode/src/nocowboy/audit/verify/loader.ts` | Findings-envelope loader and detector identity parsing. |
| `packages/opencode/src/nocowboy/audit/verify/verifier.ts` | Adds the live call timeout/retries to the verifier config contract. |
| `packages/opencode/src/nocowboy/audit/verify/repro.ts` | Reused unchanged: guarded repro, hard timeout, tree fingerprint. |
| `packages/opencode/src/nocowboy/audit/semantic/live.ts` | Extracted `runPromptCompletion`, shared by the semantic pass and the verifier. |
| `packages/opencode/src/cli/cmd/audit.ts` | `audit verify` live path, `--detector`, detector resolution. |
| `packages/opencode/src/config/config.ts` | Declares `audit.verify.permissions`, `timeout_ms` and `retries`. |

## Evidence

- `cd packages/opencode && bun run typecheck` — green (`$ tsgo --noEmit`, exit 0).
- `cd packages/opencode && bun run script/test-runner.ts nocowboy/audit` — 64 files, 64 passed, 0 failed, 0 flaky.
- `bun scripts/graph-audit.ts` — no graph finding for the new/modified files.

Fake-verifier run (real output, transport injected; no model/network call):

```
=== fake verifier: confirmed/rejected split ===
verification: 1 confirmed, 1 rejected, 0 unverified
precision: 0.50 (1 confirmed / 1 rejected)

rejected (not in the main report): 1
  src/foo.ts:10  typescript/quality-ratchet/as-any@1.0.0
    message: fabricated finding
    reason: the detector fabricated the finding

=== timeout: not proof ===
verification: 0 confirmed, 0 rejected, 2 unverified
precision: n/a (no decided findings)
unverified (no verdict): 2
  src/foo.ts:10  verifier agent timed out after 20ms

=== tree change: not proof ===
verification: 0 confirmed, 2 rejected, 0 unverified
precision: 0.00 (0 confirmed / 2 rejected)
  reason: the repro modified the working tree; a verification run must be read-only
transportCalls=0
```

## Acceptance criteria coverage

| AC | Test |
| --- | --- |
| `audit verify` works without `--attestations` and confirms/rejects hypothesis findings | `verify/cli.test.ts` — live path split/precision, envelope detector, `--detector`, `audit.semantic.model` fallback. |
| Missing evidence/repro is never confirmed; timeout and tree-change are not proof | `verify/live.test.ts` — empty evidence, timed-out repro, write-violation (model not consulted), transport timeout → `unverified`. `verify/cli.test.ts` — verifier timeout and `--no-repro` runs. |
| Rejected findings stay out of the main report; precision is computed | `verify/cli.test.ts` and `verify/live.test.ts` assert the confirmed-only report, the separate rejected section and `precision`. |
| The verifier model/agent differ from the detector's | `verify/verifier.test.ts` (existing independence checks) + `verify/live.test.ts` — the recorded verdict identity differs from the detector on both axes. |
