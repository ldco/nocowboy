# Adversarial verification of audit findings

> Part of the audit contract for v1.23.0. This document is the human-readable
> counterpart of `packages/opencode/src/nocowboy/audit/verify/`.

## Description

An audit finding is a hypothesis until someone other than its producer proves
it. LLM detectors hallucinate, mistake style for defects, and misread code;
trusting the first answer makes the audit report worse than no report. This
feature adds a narrow second opinion: every finding is checked by an
independent verifier that reads the cited code, may run the finding's repro,
and returns `confirmed` or `rejected` with evidence.

Verification is deliberately scoped to one finding at a time: re-checking one
claim is cheaper than re-reading the repository, and a verifier that cannot
prove the claim must reject it rather than restate it.

The verifier operates on the existing `AuditFinding` contract. There is no
parallel finding model: a confirmed finding keeps its id and fields and gains
the verifier's evidence; a rejected finding keeps its original shape and is
carried in a separate report section with a reason.

## Independence contract

`VerifierConfig` requires a verifier identity and a detector identity:

```ts
interface VerifierIdentity { agent: string; model: string }

interface VerifierConfig {
  verifier: VerifierIdentity
  detector: VerifierIdentity
  permission: PermissionRule[]   // read-only, repro allowed
  allowRepro: boolean
  reproTimeoutMs: number
}
```

`validateVerifierConfig` rejects the configuration when:

- the verifier agent equals the detector agent;
- the verifier model equals the detector model (case-insensitive);
- `edit` is not denied for the verifier;
- `read` is denied;
- `bash "*"` is denied (the verifier could not run a repro);
- `git commit`, `rm -rf` or output redirection are not denied;
- repro is not allowed, or the timeout is not an integer in
  `1..600000ms`.

Independence is therefore structural, not a prompt instruction. The built-in
`reviewer` agent already satisfies it: it is read-only and runs a different
model family from the worker. `resolveVerifierConfig` also refuses to attach a
permission descriptor to an agent name other than the one the descriptor
describes, so configuration cannot silently grant write access to another
agent.

Configuration lives under `audit.verify` in `nocowboy.json`:

```json
{
  "audit": {
    "verify": {
      "agent": "reviewer",
      "model": "moonshotai/kimi-k3",
      "allow_repro": true,
      "repro_timeout_ms": 120000
    }
  }
}
```

Defaults: agent `reviewer`, model `moonshotai/kimi-k3`, repro allowed, timeout
120000 ms.

The CLI consumes every field:

- `agent` names the independent verifier in the verdict (`reviewer` by default);
- `model` is the fallback when the attestation does not name a verifier model;
- `allow_repro: false` disables repro execution for the run (the verifier then
  relies on its own evidence);
- `repro_timeout_ms` is the hard timeout passed to every repro.

The CLI applies the shipped read-only `verifierPermission` policy rather than
the caller's effective ruleset, so a global YOLO/user permission override
cannot turn the verification runner into a writer. The project config is read
through the normal resolved-config path (`Config.Service`), not by parsing
`nocowboy.json` by hand.

## Verdict contract

```ts
type VerifierVerdictKind = "confirmed" | "rejected"

interface VerifierVerdict {
  findingId: string
  verdict: VerifierVerdictKind
  evidence: string[]
  reason: string              // always non-empty for a rejection
  method: "automated" | "manual"
  verifier: VerifierIdentity
  repro?: ReproResult
  attestation?: { witness: string; at: string }
}
```

Rules enforced by the orchestrator (`verifyFinding`):

1. `verifyFinding`/`verifyFindings` assert the independence and read-only
   configuration **before** the runner is invoked.
2. A confirmed verdict with no verifier evidence is downgraded to `rejected`
   with the reason "the verifier confirmed without evidence". The finding's
   own evidence never counts: a detector can fabricate supporting text.
3. A rejection always carries a reason; a missing reason is replaced with an
   explicit fallback instead of producing a reasonless rejection.
4. If the repro modified the working tree, the finding is rejected immediately
   and the runner is not consulted — a write during verification invalidates
   the run.
5. A runner failure produces `unverified`, not `rejected`: an unavailable
   verifier must not corrupt precision.

## Repro runner

`createReproRunner` runs one command per finding with two independent guards.

**Prevention.** The command line is tokenized without a shell. Quotes group
arguments; shell metacharacters (`;`, `|`, `&`, `$`, backticks, `>`, `<`,
parentheses, line breaks) are rejected. The resulting argv is passed directly
to spawn. Mutating binaries (`rm`, `mv`, `cp`, `mkdir`, `touch`, `sed -i`,
`tee`, `dd`, shells, `sudo`, …), non-read-only `git` subcommands, dependency
mutations (`bun install`, `npm add`, …), write flags (`--fix`, `--write`,
`--in-place`), and `tsc` without `--noEmit` are refused before a process
exists.

**Detection.** A tree fingerprint is captured before and after the run. The
default is a git fingerprint (porcelain status with untracked files plus the
binary diff against `HEAD`, hashed), with `GIT_OPTIONAL_LOCKS=0` so taking it
cannot itself write. A fingerprint change turns the result into
`write-violation`; the verifier rejects the finding. When the directory is not
a git worktree the fingerprint is unavailable and the run relies on command
prevention.

Every run has a hard wall-clock timeout (`AbortController` + kill). Output is
clipped, and `spawn`/`snapshot` are injectable so tests never execute a real
process.

## Manual attestation

When repro cannot be automated, a human spot-check is recorded as an
attestation:

```json
{
  "verifier": { "agent": "reviewer", "model": "moonshotai/kimi-k3" },
  "detector": { "agent": "worker", "model": "deepseek/deepseek-v4-flash" },
  "attestations": [
    {
      "findingId": "af_…",
      "verdict": "confirmed",
      "evidence": ["manually reproduced and read the output"],
      "witness": "nikita",
      "at": "2026-11-06T20:00:00.000Z"
    }
  ]
}
```

`parseAttestationFile` validates the file at the trust boundary: a confirmed
attestation needs evidence, a rejected one needs a reason, the witness and an
ISO timestamp are required, duplicate finding ids are refused.
`createAttestationRunner` turns the file into a `VerifierRunner`; the verdict
records `method: "manual"` and the witness/timestamp, so a spot-check is never
indistinguishable from an automated run.

## Report and precision

`verifyFindings` returns a `VerificationReport`:

- `confirmed` — findings that passed; confidence is `confirmed` and the
  verifier's evidence (plus the repro outcome) is merged into `evidence`;
- `rejected` — original findings paired with their verdict and reason;
- `unverified` — findings for which no verdict was produced;
- `precision = confirmed / (confirmed + rejected)`, or `null` when nothing was
  decided. Unverified findings are excluded from the denominator.

`renderVerificationText` renders the confirmed findings through the existing
`renderText`, then prints the rejected section, the unverified section and the
precision line:

```
verification: 3 confirmed, 1 rejected, 0 unverified
precision: 0.75 (3 confirmed / 1 rejected)

rejected (not in the main report): 1
  ...
    reason: the detector fabricated the finding
```

Rejected findings never appear in the main (confirmed-only) report. The JSON
form (`toVerificationJson`) keeps the same separation for machine consumers.

## CLI

```
nocowboy audit verify --input findings.json --attestations verdicts.json [--json] [--no-repro]
```

The independent verifier runs elsewhere (the `reviewer` agent or a dedicated
verifier) and writes the verdict file. The file must declare the `detector`
identity; the `verifier` identity is optional, with `verifier.agent` and
`verifier.model` taking precedence over `audit.verify.agent`/`model`, then the
defaults. Independence is never guessed from the finding itself. The command
merges the verdicts, runs each finding's repro through the guarded read-only
runner unless `--no-repro` is given or `audit.verify.allow_repro` is false, and
prints the confirmed-only report, the rejected section and the precision
metric. `--json` emits `confirmed`, `rejected`, `unverified`, `precision` and
`totals`.

## Rule catalog

The verifier registers its finding class in `CORE_RULES` so
`nocowboy audit rules` names it like every other rule:

| Field | Value |
|---|---|
| `language` | `typescript` |
| `id` | `audit-verification/unverified-semantic-finding` |
| `version` | `1.0.0` |
| `scope` | `{packages/opencode,packages/core,packages/llm}/src/**/*.ts` |
| `detector` | `semantic` |
| `autofixable` | `false` |

The entry is appended, not inserted: the pre-existing catalog order is part of
the registry contract.

## Code map

| File | Responsibility |
|---|---|
| `src/nocowboy/audit/verify/verifier.ts` | config/independence checks, verdict orchestration, attestations, report and precision |
| `src/nocowboy/audit/verify/repro.ts` | shell-free command parsing, mutation prevention, timeout, tree fingerprint |
| `src/cli/cmd/audit.ts` | `audit verify` command |
| `src/config/config.ts` | `audit.verify` schema |
| `test/nocowboy/audit/verify/` | contract, repro, CLI and fixture tests |

## Tests

- `verifier.test.ts` — independence/read-only configuration (including the
  shipped reviewer agent), fabricated finding rejection, evidence requirement,
  rejected-section separation, precision, unverified handling, write-violation
  rejection, manual attestations.
- `repro.test.ts` — tokenizer, metacharacter refusal, mutation denylist, argv
  execution, hard timeout, output clipping, tree-fingerprint violations,
  spawn errors.
- `cli.test.ts` — verdict merging, precision printing, JSON output, malformed
  input diagnostics.
