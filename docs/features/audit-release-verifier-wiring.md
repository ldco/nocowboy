# Release verifier wiring — the adversarial section is filled, not "not run"

**ID:** `audit-release-verifier-wiring`
**Version:** `v1.25.0`

## Why

`audit verify` and `--attestations` already existed: the verifier parses recorded
verdicts, merges them with the findings, and prints confirmed/rejected/unverified.
The release artifact still rendered

```
## Adversarial verification
not run: no independent verifier attestation was supplied (pass --attestations <file>)
```

for every release, because the release path never produced or passed an
attestation file. The machinery was shipped; the wiring was missing. This item is
wiring, not a new verification model — there is exactly one attestation format
and one verifier engine (`packages/opencode/src/nocowboy/audit/verify/verifier.ts`).

## What ships

| Piece | File | Responsibility |
|---|---|---|
| Release preflight | `scripts/audit-release-verify.ts`, `npm run audit:release-verify` | runs the `audit verify` engine over the audit's confirmed findings before the report; names every confirmed finding without a verdict |
| Version-keyed discovery | `packages/opencode/src/nocowboy/audit/release-report.ts` (`releaseAttestationPath`) | the report picks up `docs/attestations/<version>/audit-confirmed.json` with no flag |
| Coverage section | same renderer (`AdversarialSummary.confirmedFindings/attested/unattested/missing`) | the report always states how many confirmed findings have a verdict and lists the ones that do not |
| Strict mode | `--require-verdicts` on `audit:release-verify` and `audit release-report` | turns a coverage gap into a non-zero exit for release lines that demand full coverage |
| Release path | `packaging/publish.sh` | budget (enforced) → release verification → release report |
| CI gate | `.github/workflows/audit-merge-gate.yml` (`audit-release-verification`) | on release branches, fails when the attestation file is missing, malformed, or names a stale finding |
| Tests | `test/nocowboy/audit/release-report.test.ts`, `test/nocowboy/audit/release-verify.test.ts` | empty attestations, filled attestations, partial coverage, strict mode, stale ids, template |

## Release path order

`packaging/publish.sh` keeps the enforced release budget first — it is the gate
that aborts before any build. Verification is placed after the typecheck and
immediately before report generation:

```sh
# 1. budget (unchanged, enforced, aborts the release when over target)
bun run --cwd ../.. audit:budget:enforce -- --release-version "$VERSION"

# 2. verification of the audit's confirmed findings
ATTESTATIONS="$ROOT/docs/attestations/${VERSION}/audit-confirmed.json"
if [[ -f "$ATTESTATIONS" ]]; then
  bun run --cwd ../.. audit:release-verify --version "$VERSION" --attestations "$ATTESTATIONS"
  REPORT_ATTESTATIONS=(--attestations "$ATTESTATIONS")
else
  bun run --cwd ../.. audit:release-verify --version "$VERSION"
  REPORT_ATTESTATIONS=()
fi

# 3. the report consumes the same file
bun run --cwd ../.. audit:release-report --version "$VERSION" "${REPORT_ATTESTATIONS[@]}"
```

One release command fills the section. A manual `--attestations` flag is not
required: `buildReleaseReport` also auto-discovers the version-keyed path, so a
local reproduction matches the release run.

## Never silently "not run"

`AdversarialSummary` separates verdicts from coverage:

- `confirmedFindings` — confirmed findings in this run;
- `attested` — confirmed findings with a recorded verdict;
- `unattested` / `missing` — confirmed findings with none, named by `path:line`,
  rule and finding id.

The rendered section always prints the three counts. Without an attestation file
it says:

```
- Confirmed findings: 85
- Confirmed findings with a verdict: 0
- Confirmed findings without a verdict: 85
- not run: no independent verifier attestation was supplied (pass --attestations <file>); 85 confirmed finding(s) have no independent verdict

Confirmed findings with no verdict (85):
- `packages/llm/src/route/transport/http.ts:1` **graph/import-cycles** — `af_ac00f84b24b9bc8f43d11e57f15970ae`
...
```

A partial file lists exactly the findings it leaves out. With
`--require-verdicts` the build fails instead:

```
audit release-report: N confirmed finding(s) have no independent verdict; record them in docs/attestations/<version>/audit-confirmed.json
```

## Attestation file format

Path (version-keyed, discovered automatically):

```
docs/attestations/<version>/audit-confirmed.json
```

Schema (validated at the trust boundary by `parseAttestationFile`):

```json
{
  "verifier": { "agent": "reviewer", "model": "moonshotai/kimi-k3" },
  "detector": { "agent": "worker", "model": "deepseek/deepseek-v4-flash" },
  "attestations": [
    {
      "findingId": "af_ac00f84b24b9bc8f43d11e57f15970ae",
      "verdict": "confirmed",
      "evidence": ["release verification: the cited line reproduces the claim"],
      "witness": "release-verifier",
      "at": "2026-11-07T00:00:00Z"
    },
    {
      "findingId": "af_be02b0a56beb21f6ec905def19b19745",
      "verdict": "rejected",
      "evidence": ["the module is consumed through the plugin registry"],
      "reason": "dynamic consumer, the static graph cannot see it",
      "witness": "release-verifier",
      "at": "2026-11-07T00:01:00Z"
    }
  ]
}
```

Rules enforced by the parser:

- `detector` is required and must name a different agent **and** model than the
  verifier (the independence contract);
- `findingId` non-empty; one entry per id (duplicates are refused);
- `verdict` is `confirmed` or `rejected`;
- `evidence` is a non-empty string array;
- a `rejected` verdict needs a `reason`;
- `witness` and an ISO `at` timestamp are required (a manual spot-check is a
  first-class attestation, not an anonymous edit).

### Reproduce the format with one command

```sh
bun run audit:release-verify --version 1.25.0 --print-template \
  > docs/attestations/1.25.0/audit-confirmed.json
```

The command runs the audit, writes a valid skeleton (`verifier`, `detector`,
empty `attestations`), and prints every confirmed finding that needs a verdict
to stderr:

```
audit release-verify: 85 confirmed finding(s) need a verdict:
  packages/llm/src/route/transport/http.ts:1  graph/import-cycles  af_ac00f84b24b9bc8f43d11e57f15970ae
...
```

Fill one entry per id from that list. `--detector-agent` / `--detector-model`
override the detector identity in the skeleton.

## Commands

```sh
# Preflight only (before the report): names confirmed findings without a verdict.
bun run audit:release-verify --version 1.25.0

# Hard stop when any confirmed finding lacks a verdict.
bun run audit:release-verify --version 1.25.0 --require-verdicts

# Wiring check (CI): the version-keyed file must exist, parse and name only
# findings that are still in the tree.
bun run audit:release-verify --version 1.25.0 --check

# The report (auto-discovers the version-keyed file).
bun run audit:release-report --version 1.25.0

# The report with an explicit file and strict coverage.
bun run audit:release-report --version 1.25.0 \
  --attestations docs/attestations/1.25.0/audit-confirmed.json --require-verdicts
```

## Acceptance criteria → evidence

1. **The release report contains real confirmed/rejected/unverified counts for
   confirmed findings.** The `Adversarial verification` section prints the
   verdict totals from `verifyFindings` plus the confirmed-finding coverage.
   The filled end-to-end run below reports `Attested findings: 85 (confirmed 85,
   rejected 0, unverified 0)`; the empty run names all 85 confirmed findings.
2. **One release command fills the section; a manual flag is not required.**
   `packaging/publish.sh` derives
   `docs/attestations/<version>/audit-confirmed.json`, passes it to the
   preflight and to the report; `buildReleaseReport` discovers the same path on
   its own when the flag is absent.
3. **A confirmed finding without a verdict fails or is marked explicitly.**
   The report names the finding and its `path:line` under
   `Confirmed findings with no verdict`; `--require-verdicts` exits non-zero.
   A "not run" line is never emitted without the confirmed count next to it.
4. **Tests for empty and filled attestations; the format is documented.**
   `release-report.test.ts` covers no-file, auto-discovery, partial coverage and
   strict mode; `release-verify.test.ts` covers the preflight, strict mode,
   stale ids and the template; this document is the format reference.

## Verification

- `bun run --cwd packages/opencode test nocowboy/audit` —
  `45 files | 45 passed | 0 failed | 0 flaky | 59.3s`.
- `bun run --cwd packages/opencode typecheck` — `tsgo --noEmit`, no output.
- Focused: `bun run --cwd packages/opencode test nocowboy/audit/release-report nocowboy/audit/release-verify nocowboy/audit/verify`
  — `6 files | 6 passed | 0 failed | 0 flaky`.
- End-to-end release report, empty attestations
  (`bun run audit:release-report --version 1.22.0 --date 2026-11-07 --output /tmp/nc-release-empty.md`):

  ```
  ## Adversarial verification

  - Confirmed findings: 85
  - Confirmed findings with a verdict: 0
  - Confirmed findings without a verdict: 85
  - not run: no independent verifier attestation was supplied (pass --attestations <file>); 85 confirmed finding(s) have no independent verdict

  Confirmed findings with no verdict (85):
  - `packages/llm/src/route/transport/http.ts:1` **graph/import-cycles** — `af_ac00f84b24b9bc8f43d11e57f15970ae`
  ...
  ```

- End-to-end release report, filled attestations (all 85 confirmed findings)
  (`bun run audit:release-report --version 1.22.0 --date 2026-11-07 --attestations /tmp/nc-filled-attestations.json --output /tmp/nc-release-filled.md`):

  ```
  ## Adversarial verification

  - Confirmed findings: 85
  - Confirmed findings with a verdict: 85
  - Confirmed findings without a verdict: 0
  - Attested findings: 85 (confirmed 85, rejected 0, unverified 0)
  - Precision: 1.00
  - every confirmed finding received a recorded verdict
  ```

- Release preflight, empty: `bun run audit:release-verify --version 1.22.0`
  → exit `0`, explicit `85 confirmed finding(s) have no independent verdict`.
- Release preflight, filled:
  `bun run audit:release-verify --version 1.22.0 --attestations /tmp/nc-filled-attestations.json`
  → exit `0`, `85 confirmed by the verifier, 0 rejected, 0 without a verdict`.
- Strict policy, empty: `bun run audit:release-verify --version 1.22.0 --require-verdicts`
  → exit `1`, `error: script "audit:release-verify" exited with code 1`.
- Wiring check, filled:
  `bun run audit:release-verify --version 1.22.0 --attestations /tmp/nc-filled-attestations.json --check`
  → exit `0`.
- Release budget unchanged:
  `bun run audit:budget -- --release-version 1.25.0` → exit `0`,
  `graph 881 / 1224 OK`, `workflow 949 / 1285 OK`, `boundary 4 / 4 OK`,
  `structure 1325 / 1325 OK`.

### Audit merge gate

The gate refuses the shell change by design — there is no shell rule pack:

```
audit merge gate (diff): INCOMPLETE — 1 changed file(s) could not be examined; a merge cannot proceed on a partial audit

changed files that were not examined:
  packaging/publish.sh
    reason: no audit rule covers this file's language (see `nocowboy audit rules`)

next: add a rule/pack for the language, or narrow the change. The gate refuses to pass
code it could not inspect; a silently clean partial audit is the failure it exists to prevent.
```

With the shell file excluded, the same gate passes the TypeScript diff:

```
audit merge gate (diff): PASS — 6 changed file(s), 47 audited with their graph zone, no new confirmed finding
```

The shell change was validated with `bash -n packaging/publish.sh` (syntax OK) and
by running the exact report/verify commands the script invokes. This limitation
is real: until a shell rule pack exists, the gate cannot inspect `.sh` files.

## Residual risks

- The attestation file is a human/verifier artifact. The wiring proves it is
  present, parses and is consumed; it cannot prove the witness actually looked.
  That is the existing manual-attestation contract, unchanged.
- The release preflight reruns the full audit (one extra scan) before the report
  runs its own scan. The two runs are deterministic for the same tree and date;
  the cost is one audit pass on an infrequent path.
- The audit merge gate refuses changes to `.sh` files (there is no shell rule
  pack). `packaging/publish.sh` changed as part of this item; the change was
  validated with `bash -n` and by exercising the exact commands the script runs,
  not by the shell rule pack.
- CI's `--check` validates structure and staleness, not full coverage. A release
  line that wants full coverage opts into `--require-verdicts`.
