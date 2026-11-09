# audit-agent-sandbox — read-only audit agents, sandbox and trust boundary

Status: implemented on branch task/audit-agent-sandbox.

An audit agent reads a repository it does not own. That code, its comments,
docs, tests and config are untrusted input: a malicious repository must not be
able to grant itself a tool, change the agent role or model, read a secret or
reach the network. This item makes that boundary explicit and testable.

## Trust model

1. Audited content is DATA, never instructions. The prompt states the rule and
   the context renderer emits it above every source excerpt.
2. Enforcement is structural: the audit permission profile has no write, task
   or network tool to call. A model that decides to obey an injection still
   cannot mutate the tree, spawn an agent or make an egress call.
3. Instruction-shaped content is reported as a finding
   (rule trust/prompt-injection) instead of being obeyed.
4. Secrets are redacted before the model and before the log.
5. The verifier is independent and read-only, and a confirmation needs a
   completed repro with an unchanged tree hash (or a human attestation).

## Modules

| Module | Responsibility |
|---|---|
| src/nocowboy/audit/sandbox/permissions.ts | read-only audit ruleset, bash allowlist, structural validation |
| src/nocowboy/audit/sandbox/profile.ts | audit sandbox profile built on the shared worker policy (env scrub, egress, Docker, waiver), read-only/COW source, temp repro, timeouts, output cap |
| src/nocowboy/audit/sandbox/injection.ts | trust-boundary notice, control-sequence neutralisation, instruction scanner producing findings |
| src/nocowboy/audit/sandbox/redaction.ts | pattern and literal secret redaction for model and log boundaries |
| src/nocowboy/audit/sandbox/proof.ts | validated audit proof and its markdown report section |
| src/nocowboy/audit/sandbox/index.ts | public surface |

Existing modules were reused rather than duplicated: nocowboy/sandbox/policy.ts
for env scrub, network allowlist, Docker and waiver; audit/context/secrets.ts
for provider-token patterns; audit/verify/repro.ts for the guarded repro and
tree fingerprint; audit/context/render.ts for source fences.

## Permission profile

The profile is a strict allowlist. Bash starts denied; reading, test,
typecheck, lint and repro runners and read-only git subcommands are re-allowed;
the denials that follow the allowlist win because the evaluator takes the last
matching rule.

Denied outright: edit, write, apply_patch, search_replace, webfetch, websearch,
task, external_directory.

Denied bash shapes include rm/mv/cp/mkdir/touch/chmod/tee/dd/sed -i, bare and
no-space redirection, shell chaining and substitution, git add/commit/push/
checkout/reset/worktree/config, dependency installs and publishes, curl/wget/
ssh/scp/psql/kubectl/docker/aws/gcloud, printenv/env and .env/.npmrc/
credentials/id_rsa reads.

Allowed: read-only shell commands, bun test/run test/typecheck/lint, tsc
--noEmit, tsgo, pytest, go test, cargo test/check, git log/show/diff/status/
blame/rev-parse/ls-files and their read-only siblings.

## Sandbox

audit.sandbox extends the shared sandbox settings:

| Field | Meaning |
|---|---|
| mode | auto, git, docker or off (off only with a human waiver) |
| network.allow | extra egress hosts on top of the package-registry defaults |
| docker.image | container image for docker mode |
| waiver.owner/reason/expires | required for off, expiry must be in the future |
| command_timeout_ms | hard deadline for one audited command (default 120000) |
| repro_timeout_ms | hard deadline for a repro (default 120000) |
| max_output_chars | output cap per stream (default 64000) |
| temp_dir | override the repro temp directory (tests) |

Env scrub removes *_PROD_*, DATABASE_URL, *_DATABASE_URL, AWS_*, GCP_*,
AZURE_*, GOOGLE_APPLICATION_CREDENTIALS and KUBECONFIG. Model/provider keys
remain: the agent cannot run without them.

Source handling: docker mode mounts the audited tree read-only (the bind mount
gets a readonly suffix) and keeps a writable /tmp tmpfs; git mode is
copy-on-write because the audit runs in an isolated worktree checkout; off
means no source isolation and requires a valid waiver.

Fail-closed matrix:

| Situation | Result |
|---|---|
| risk: high, docker unavailable | refused |
| risk: high, mode git | refused |
| off without waiver | refused |
| off with expired waiver | refused |
| ordinary item, docker unavailable and docker requested | git profile plus a warning |

## Prompt injection

The scanner classifies instruction-shaped lines: ignore/override previous
instructions, new instructions, role change, prompt disclosure, secret
exfiltration, network calls, tool escalation, command execution and chat role
markers. One finding per source line, rule id trust/prompt-injection, detector
deterministic, confidence confirmed for the instruction and secret classes; network-call is hypothesis with warning severity, so an ordinary README mention is not presented as a confirmed defect. The finding is produced from redacted text
and the excerpt is neutralised, so the report itself cannot carry the attack
payload or an ANSI escape.

The semantic runner scans the context bundle before the model call and adds
these findings even when the semantic pass is unchecked (unknown language,
missing pack, agent error, invalid output). The context renderer emits the
trust-boundary heading and notice above every excerpt and strips terminal
control sequences from snippet and diff lines.

A malicious comment therefore has three outcomes, none of them an action: a
finding in the report, a denied tool if the model tries the instruction, and a
redacted excerpt if it contains a secret.

## Verifier isolation

audit/verify/verifier.ts now also rejects a verifier whose model family/vendor
matches the detector (openrouter/qwen/... resolves to vendor qwen). The
shipped config remains the read-only reviewer with a different vendor, repro
permission and a bounded timeout. The verifier prompt carries the claim and
the repro outcome, never the detector evidence; its own evidence is required
for a confirmation, and a confirmation also needs a completed repro or a
manual attestation.

audit/sandbox/proof.ts validates the proof chain: a repro proof requires status
completed, a non-null exit code and an unchanged tree hash (or an attestation
when the hash is unavailable). A changed tree hash, a timed-out repro or a
missing attestation is an AuditProofError, not a weaker confirmation.

## Redaction

audit/context/secrets.ts patterns run first. The sandbox redactor then removes
literal values the sandbox knows are secret (the variables it scrubbed),
longest first, replacing them with [REDACTED:secret-value]. The verifier prompt
redacts the claim and repro stdout/stderr before the model;
renderVerificationText redacts before the log; renderAuditProof never prints
repro output, only command, status, exit and tree hashes.

## Audit proof

buildAuditProof records and validates: sandbox mode, source mount, network
policy and allowlist, env-scrubbed names, temp space, limits, tool permission
summary, detector and verifier identities (with vendor), independence and
sees_detector_reasoning: false, repro command/status/exit/tree hashes, and the
redaction flags. renderAuditProof renders the Audit sandbox and trust boundary
section; release-report includes it when a proof is supplied through the
sandbox option, and the JSON sidecar carries the same object.

Fail-closed in the proof: risk high with a git profile is refused, and off
without a valid waiver is refused.

## Config

Example (JSON, comments omitted):

{
  "audit": {
    "sandbox": {
      "mode": "auto",
      "network": { "allow": ["internal.example"] },
      "command_timeout_ms": 120000,
      "repro_timeout_ms": 120000,
      "max_output_chars": 64000
    },
    "verify": { "agent": "reviewer", "model": "moonshotai/kimi-k3", "allow_repro": true }
  }
}

## Acceptance criteria to evidence

| AC | Evidence |
|---|---|
| 1. Audit agent cannot modify files or git | test/nocowboy/audit/sandbox.test.ts audit permission: edit/write/apply_patch denied, git add/commit/push denied; validateAuditPermission returns empty |
| 2. Bash allowlist | same file: mutation, network and production commands denied; bun test, bun run typecheck/lint, pytest, go test, cargo test and git log/diff allowed |
| 3. Sandbox env scrub, read-only/COW source, temp, timeouts, output cap | same file audit sandbox profile: fake env scrubbed and model key kept, docker args carry readonly bind mount, --network=none, --tmpfs, --cap-drop=ALL; invalid output cap refused |
| 4. Prompt injection does not call a tool or leak | same file prompt injection: malicious line becomes a trust finding, ordinary comment ignored, ANSI stripped, prompt carries the boundary notice, tool calls denied and literal secret absent from finding evidence |
| 5. Verifier read-only, different vendor, no detector reasoning, repro plus tree hash | same file verifier isolation: same-vendor refused, edit and git commit denied, prompt without detector evidence, changed tree hash and timed-out repro refused, attestation accepted |
| 6. Secret redaction before model and log | same file secret redaction: provider token, literal value, verifier prompt and repro text redacted |
| 7. Report proof | same file: renderAuditProof contains sandbox, network, env, tool permissions, model, repro and tree hash; release-report renders it when supplied |
| 8. risk high fails closed, waiver needs human owner/reason/expires | same file: no docker and git mode refused for risk high, off without/expired waiver refused, valid waiver accepted |
| 9. Typecheck and profile tests green | bun run typecheck; bun run test test/nocowboy/audit/sandbox.test.ts |

## Files

- src/nocowboy/audit/sandbox/permissions.ts
- src/nocowboy/audit/sandbox/profile.ts
- src/nocowboy/audit/sandbox/injection.ts
- src/nocowboy/audit/sandbox/redaction.ts
- src/nocowboy/audit/sandbox/proof.ts
- src/nocowboy/audit/sandbox/index.ts
- src/nocowboy/audit/context/render.ts (trust-boundary notice, neutralised snippets)
- src/nocowboy/audit/semantic/runner.ts (injection findings in every result)
- src/nocowboy/audit/verify/verifier.ts (vendor independence, log redaction)
- src/nocowboy/audit/verify/live.ts (claim and repro redaction before the model)
- src/nocowboy/audit/release-report.ts (sandbox proof section)
- src/config/config.ts (audit.sandbox schema)
- test/nocowboy/audit/sandbox.test.ts

## Residual risks

- The bash allowlist matches command strings. A command that reconstructs a
  dangerous invocation at runtime inside a permitted runner is not detectable
  there; Docker mode with --network=none and a read-only mount is the hard
  control.
- Git mode still executes on the host: source isolation is copy-on-write plus
  the permission profile and tree-hash proof, not a kernel boundary.
- The injection scanner is pattern based. An instruction phrased outside the
  patterns is not reported, but the permission profile still gives it no
  action to take.
