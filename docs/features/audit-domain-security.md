# Web-security audit domain

> Part of the audit contract for v1.26.0. This document is the human-readable
> counterpart of `packages/opencode/src/nocowboy/audit/rules/security.ts` and
> `packages/opencode/src/nocowboy/audit/rules/security/*`, with the corpus in
> `packages/opencode/test/nocowboy/audit/security/`.

## Description

Security is a discipline, not a list of sinks. The domain maps fourteen required
categories onto concrete checks, keeps the deterministic ones in the same
finding contract as the rest of the audit, and names every manual or unchecked
control instead of silently passing it. The frame is OWASP ASVS 5.0, the OWASP
Top 10, CWE/SANS Top 25 and NIST SSDF.

Every finding carries the ASVS requirement and CWE ids twice: in the message and
as evidence lines (`ASVS 6.2.1`, `CWE-916`). Severity, confidence, path, line and
a runnable `repro` come from the shared `AuditFinding` contract.

## Category map

`SECURITY_CATEGORIES` is the single source of truth; the registry, the scan and
the tests read it. A non-manual category must name at least one check and one
corpus case (`security.test.ts` resolves every id).

| category | ASVS | checks | corpus |
|---|---|---|---|
| `authentication` | V6 | `security/auth-weak-password-hash`, `security/auth-plaintext-password-compare`, `security/auth-weak-reset-token`, `security/auth-session-fixation`, `security/auth-login-without-lockout` | `sec-auth-defect`, `sec-auth-clean` |
| `authorization` | V8 | `security/authz-idor`, `security/authz-privilege-from-client`, `security/authz-admin-route-unprotected` | `sec-authz-defect`, `sec-authz-clean` |
| `session` | V7, V9, V10 | `security/session-cookie-flags`, `security/session-csrf-missing`, `security/jwt-alg-none`, `security/jwt-decode-unverified`, `security/jwt-no-expiry`, `security/oauth-missing-state`, `security/oauth-missing-pkce`, `security/oauth-open-redirect` | `sec-session-defect`, `sec-session-clean` |
| `input` | V1, V2 | `security/sql-injection`, `security/nosql-injection`, `security/command-injection`, `security/path-traversal`, `security/prototype-pollution`, `security/header-injection`, `security/log-injection`, `security/xxe-unsafe-parser`, plus reused `language/typescript/ts-unsafe-html-sink`, `language/typescript/ts-dynamic-eval`, `language/python/py-pickle-load`, `language/python/py-unsafe-yaml-load`, `language/python/py-dynamic-eval`, `language/python/py-subprocess-shell-true` | `sec-input-defect`, `sec-input-clean`, `sec-input-py-defect`, `sec-input-py-clean` |
| `ssrf` | V12 | `security/ssrf-user-url`, `security/ssrf-metadata-endpoint`, `security/ssrf-redirect-follow` | `sec-ssrf-defect`, `sec-ssrf-clean` |
| `crypto` | V11, V12 | `security/weak-crypto-algorithm`, `security/legacy-sha1-hash`, `security/tls-verification-disabled`, `security/insecure-random-token`, `security/secret-in-log`, plus reused `language/typescript/ts-hardcoded-secret` | `sec-crypto-defect`, `sec-crypto-clean` |
| `api-abuse` | V4 | `security/api-unbounded-pagination`, `security/api-exposes-secret-field`, cited `api/mass-assignment`, `api/graphql-introspection-enabled`, `api/graphql-no-depth-limit`, `api/webhook-unverified`, `api/rest-missing-idempotency`, `api/cors-wildcard-credentials`, and the devops rate-limit checks `devops/{nginx,traefik,caddy,envoy,haproxy}/no-rate-limit` | `sec-api-defect`, `sec-api-clean` |
| `business-logic` | V2 | `security/logic-price-from-client`, `security/logic-negative-quantity`, `security/logic-toctou` | `sec-logic-defect`, `sec-logic-clean` |
| `files` | V5 | `security/upload-unrestricted`, `security/zip-archive-bomb`, `security/upload-original-name` | `sec-files-defect`, `sec-files-clean` |
| `cloud-infra` | V13 | `security/iam-wildcard`, `security/public-storage-bucket`, `security/ci-secret-echo`, reused `devops/docker/root-user` (devops) and `asset/infra-iac-open-ingress` (asset), cited `devops/docker/latest-tag`, `devops/ci/unpinned-action`, `deps/lockfile-integrity` | `sec-cloud-defect`, `sec-cloud-clean` |
| `data-protection` | V14 | `security/pii-in-log` | `sec-data-defect`, `sec-data-clean` |
| `observability` | V16 | `security/stack-trace-exposure`, `security/debug-endpoint` | `sec-observability-defect`, `sec-observability-clean` |
| `config` | V13 | `security/default-credentials`, `security/debug-mode-enabled`, cited devops proxy checks `devops/{nginx,traefik,caddy,envoy,haproxy}/missing-security-headers`, `devops/{nginx,traefik,caddy,envoy,haproxy}/missing-tls*`, `devops/{nginx,traefik,caddy,envoy,haproxy}/exposed-admin*` | `sec-config-defect`, `sec-config-clean` |
| `threat-model` | V15 | manual only (`manual/threat-model-signoff`) | — |

Totals: 48 own rules, 7 reused language-pack detectors, 1 reused asset
detector, 1 reused devops detector, and 31 cited checks (6 API, 24 devops,
1 dependency). The reused detectors run through their existing pipelines, so a
fix to `ts-unsafe-html-sink`, `py-pickle-load`, `asset/infra-iac-open-ingress`
or `devops/docker/root-user` reaches the security domain without a second copy.
The asset reuse resolves the type through `assetTypeForPath` (the catalog
matcher); the devops reuse runs `analyzeInfraFiles` on the infra file and
filters by the mapped rule id.

Overlap decisions (reviews F1/F2 and the devops merge): `security/container-runs-as-root`
and `security/security-group-open` were removed. `devops/docker/root-user` is
the single container-root detector; the devops adapters are the single owner of
proxy TLS/headers/rate-limit/admin and Docker/CI pinning. `asset/infra-iac-open-ingress`
remains the single `0.0.0.0/0` detector because the devops IaC adapter does not
evaluate ingress CIDRs. The prometheus/grafana admin bind is genuinely
uncovered by devops and is reported as `unchecked/observability-admin`, never as
clean. There is no second implementation and no silent double coverage.

### Deterministic vs hypothesis

- `confirmed`: an unambiguous construct — a broken algorithm literal, `none`
  JWT algorithms, a metadata endpoint literal, a dynamic SQL/command string
  built from a request accessor, a wildcard IAM action, a public bucket ACL, a
  stack trace in a response, a default credential, debug mode on.
- `hypothesis`: context-dependent — IDOR, admin route without middleware,
  missing CSRF/lockout, client-controlled redirects, business-logic and upload
  checks. The audit proves the construct, not the exploit.

### Semantic share

`packages/opencode/src/nocowboy/audit/semantic/security.ts` adds the vocabulary
the deterministic rules cannot prove: `authorization`, `idor`,
`business-logic`, `ssrf`, `deserialization`, `data-flow` and `threat-model`.
`semantic/prompt.ts` injects a `## Security focus` section, so the existing
semantic pipeline covers authz logic, IDOR, workflow abuse, SSRF, data flow and
the threat model without a second agent. The validator still forces
`confidence: "hypothesis"` and the adversarial verifier is the only component
that can confirm a claim. Manual attestation (pentest, cloud IAM review,
threat-model sign-off) is never a semantic pass.

## Real-tree scan (precision)

The full/release path and `nocowboy audit full` enable the pass on this
repository. The first real-tree run surfaced false positives in the broad
heuristics; each was tightened rather than baselined:

- reset-token generation now requires the assignment itself to name a reset/OTP
  token (a prompt `randomIndex` or a 700 ms story timer is not one);
- SQL/command injection require both a dynamic argument **and** a web-request
  accessor (`req.query|body|params|args`), so a `PRAGMA ${statement}` with an
  internal constant or `httpOk.execute(url)` is not a finding;
- SSRF checks the URL argument only, not the headers/body of the outbound call;
- path traversal requires a request path accessor, not `request.audioPath` from
  an internal transcription DTO;
- stack-trace leakage is a response sink only (`res.json/send(... .stack)`), not
  every `return x.stack` in a TUI component;
- TLS verification has an explicit `insecureTLS` opt-in escape hatch and is not
  double-reported for it;
- SHA1 is its own **hypothesis** rule (`security/legacy-sha1-hash`): SHA1 for
  content addressing is weak but not an automatic exploit;
- documentation (`docs/**`) is out of scope: prose naming a metadata endpoint is
  a threat description, not a deployed control.

After the tightenings the real tree has **zero false positives**: every
`confirmed` `security/*` finding is the missing non-root `USER` in
`packages/opencode/Dockerfile` (a true positive), and every other own-rule
finding is `hypothesis`. The reused `ts-unsafe-html-sink`/`ts-dynamic-eval`
findings are the pre-existing language-pack results, already in the main audit
section; the security section aggregates them under `input`/`crypto`.

## Report section

`buildSecurityReport` aggregates the scan into per-category rows: status
(`checked`, `empty`, `manual`, `unchecked`), checks, corpus size, files,
findings, confirmed count and gate. `renderSecuritySection` emits
`## Security` into the release/full report and the CLI full text. A category
with no detected surface is `empty` with the reason `no surface detected`; it is
never rendered as clean. Every unchecked area and every manual attestation is
listed by id.

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| Corpus covers the ASVS categories: defect detected, clean without false positives | `security.test.ts` iterates `SECURITY_CATEGORIES`; each defect case must fire **exactly** its `expectedRules` (over-reach fails too), each clean case must produce zero findings. |
| Findings carry ASVS/CWE, severity, evidence, repro | `findingFor` appends `ASVS …`/`CWE-…` to the message and evidence; the per-category test asserts both, plus a valid severity and a non-empty `repro`. |
| Blocking only at FP=0 | `SECURITY_BLOCKING_CHECKS` = own `blockingEligible` rules + reused checks held at FP=0 by `precision/policy.ts`. `security.test.ts` runs each rule alone against its clean proof case and asserts zero findings; own rules are registered without the shared `blocking` flag. |
| Report has a security section with per-category coverage and explicit unchecked | `renderSecuritySection` test asserts the table, `Unchecked areas (not auto-checked)`, `Attestation required`, and the blocking list; `release-report.test.ts` requires `## Security`. |
| A test per category; no category clean without a check | The loop in `security.test.ts` creates one test per `SECURITY_CATEGORIES` entry; `threat-model` asserts `manual`, and the catalog test requires non-empty checks + corpus for every other category. |
| Real-tree FP=0 (or hypothesis-only) | The runtime test runs the full-tree `runSecurityAudit` (code + config: yaml/json/toml/tf/env and `.github/workflows`), asserts `stats.configFiles > 0`, and asserts every own `blockingEligible` rule has `evaluated > 0`, so no blocking rule silently sees zero files. It also asserts zero `confirmed` own-rule findings and proves the reused `devops/docker/root-user` hit is a true positive (no non-root `USER`). A focused test proves workflow files are in the config surface and `security/ci-secret-echo` is evaluated. Every own-rule real-tree finding is `hypothesis`. The repository-scope test proves `docs/**` is not scanned. |
| Reuse, not duplication | `reuse.ts` calls the existing `TYPESCRIPT_RULES`/`PYTHON_RULES` matchers and the asset `scanAssetFile`; API/asset/deps pipeline checks are cited by id and verified to be registered. Overlapping own container-root/open-ingress rules were deleted. |

## Corpus

The corpus is a dedicated module
(`test/nocowboy/audit/security/corpus.ts`), not an addition to the shared
precision corpus: it pins the security categories without changing the
precision report's defect-case count. It is outside the audited scope, so the
audit cannot read its own fixtures.

- 14 defect/clean pairs (28 cases): 13 category pairs on TypeScript plus one
  Python input pair, where the `sec-cloud-defect`/`sec-cloud-clean` pair carries
  five infra files each.
- `sec-input-py-defect` proves the reused `py-pickle-load`,
  `py-unsafe-yaml-load` and `py-subprocess-shell-true` detectors, plus the new
  XXE rule.
- `sec-crypto-defect` also exercises `security/legacy-sha1-hash` (SHA1 is a
  hypothesis, not a blocking rule).
- The decoy test feeds comments and string literals containing
  `createHash("md5")`, `rejectUnauthorized: false`, `fetch(req.query.url)`,
  `role = req.body.role` and `readFile(req.params.file)`; it must produce zero
  findings.

## Unchecked and manual controls

Unchecked (the source cannot decide, never a pass): `unchecked/dns-rebinding`,
`unchecked/kms-policy`, `unchecked/backup-restore`,
`unchecked/container-runtime-profile`, `unchecked/upload-content-scanning`,
`unchecked/observability-admin`.

Attestation required: `manual/mfa`, `manual/csrf-policy`,
`manual/crypto-at-rest`, `manual/crypto-key-rotation`,
`manual/data-retention`, `manual/data-masking`,
`manual/observability-audit-integrity`, `manual/observability-alerting`,
`manual/cloud-iam-review`,
`manual/threat-model-signoff` (also the whole `threat-model` category).

Coverage honesty (review F3 + devops merge): security headers, rate-limit
presence, proxy TLS and exposed proxy admin are not manual — they are cited from
the devops checks (`devops/<tool>/missing-security-headers`,
`devops/<tool>/no-rate-limit`, `devops/<tool>/missing-tls*`,
`devops/<tool>/exposed-admin*`), and supply-chain pinning is cited from
`devops/docker/latest-tag`, `devops/ci/unpinned-action` and
`deps/lockfile-integrity`. The observability admin bind has no devops adapter
and stays `unchecked/observability-admin`. Manual entries remain only for
controls no detector can decide (MFA enrollment, encryption at rest, key
rotation, retention/deletion, masking, audit-log integrity, alert routing, AV,
effective IAM review, threat-model sign-off).

## How to run

```bash
cd packages/opencode
bun run typecheck
bun run script/test-runner.ts nocowboy/audit
```

Focused suite:

```bash
cd packages/opencode
bun run script/test-runner.ts nocowboy/audit/security
```

Full report on a real tree (the full/release path enables the pass):

```bash
bun scripts/audit-full-report.ts --date 2026-11-08
```

## Files

- `packages/opencode/src/nocowboy/audit/rules/security.ts`
- `packages/opencode/src/nocowboy/audit/rules/security/{types,probe,reuse,rules-app,rules-platform,detect,report}.ts`
- `packages/opencode/src/nocowboy/audit/semantic/{security,prompt}.ts`
- `packages/opencode/src/nocowboy/audit/{registry,workflow,release-report,full-report}.ts`
- `packages/opencode/src/nocowboy/audit/languages/matcher.ts` (`codeMask` export used by call-site checks)
- `packages/opencode/src/cli/cmd/audit.ts` (full run enables the pass)
- `packages/opencode/test/nocowboy/audit/security/{corpus,security.test}.ts`
- `packages/opencode/test/nocowboy/audit/release-report.test.ts`
