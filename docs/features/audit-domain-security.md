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
| `crypto` | V11, V12 | `security/weak-crypto-algorithm`, `security/legacy-sha1-hash`, `security/tls-verification-disabled`, `security/insecure-random-token`, `security/secret-in-log`, reused `language/typescript/ts-hardcoded-secret`, cited `devops/s3/no-encryption` | `sec-crypto-defect`, `sec-crypto-clean` |
| `api-abuse` | V4 | `security/api-unbounded-pagination`, `security/api-exposes-secret-field`, cited `api/mass-assignment`, `api/graphql-introspection-enabled`, `api/graphql-no-depth-limit`, `api/webhook-unverified`, `api/rest-missing-idempotency`, `api/cors-wildcard-credentials`, and the devops rate-limit checks `devops/nginx/no-rate-limit`, `devops/traefik/no-rate-limit`, `devops/caddy/no-rate-limit`, `devops/envoy/no-rate-limit`, `devops/haproxy/no-rate-limit` | `sec-api-defect`, `sec-api-clean` |
| `business-logic` | V2 | `security/logic-price-from-client`, `security/logic-negative-quantity`, `security/logic-toctou` | `sec-logic-defect`, `sec-logic-clean` |
| `files` | V5 | `security/upload-unrestricted`, `security/zip-archive-bomb`, `security/upload-original-name` | `sec-files-defect`, `sec-files-clean` |
| `cloud-infra` | V13 | `security/iam-wildcard` (quoted JSON/HCL-jsonencode `Action`/`Resource` only), `security/public-storage-bucket` (YAML `acl:`, GCS `allUsers`, CloudFormation `AccessControl: PublicRead`), `security/ci-secret-echo`, reused `devops/docker/root-user`, `devops/terraform/public-resource`, `devops/terraform/wildcard-iam`, `devops/s3/public-bucket`, `asset/infra-iac-open-ingress`; cited `devops/docker/latest-tag`, `devops/ci/unpinned-action`, `deps/lockfile-integrity` | `sec-cloud-defect`, `sec-cloud-clean`, `sec-cloud-tf-public-defect`, `sec-cloud-tf-public-clean`, `sec-cloud-tf-wildcard-defect`, `sec-cloud-tf-wildcard-clean`, `sec-cloud-bucket-defect`, `sec-cloud-bucket-clean`, `sec-cloud-tf-jsonencode-defect`, `sec-cloud-tf-jsonencode-clean` |
| `data-protection` | V14 | `security/pii-in-log` | `sec-data-defect`, `sec-data-clean` |
| `observability` | V16 | `security/stack-trace-exposure`, `security/debug-endpoint`, cited `devops/prometheus/no-alerting` | `sec-observability-defect`, `sec-observability-clean` |
| `config` | V13 | `security/default-credentials`, `security/debug-mode-enabled`; cited `devops/nginx/missing-security-headers`, `devops/traefik/missing-security-headers`, `devops/caddy/missing-security-headers`, `devops/envoy/missing-security-headers`, `devops/haproxy/missing-security-headers`, `devops/nginx/missing-tls`, `devops/nginx/missing-tls-redirect`, `devops/traefik/missing-tls-redirect`, `devops/caddy/plain-http`, `devops/envoy/missing-tls`, `devops/haproxy/missing-tls`, `devops/nginx/exposed-admin`, `devops/traefik/dashboard-exposed`, `devops/traefik/insecure-dashboard`, `devops/caddy/exposed-admin`, `devops/envoy/admin-exposed`, `devops/haproxy/exposed-stats` | `sec-config-defect`, `sec-config-clean` |
| `threat-model` | V15 | manual only (`manual/threat-model-signoff`) | — |

Totals: 48 own rules, 7 reused language-pack detectors, 1 reused asset
detector, 4 reused devops detectors, and 33 cited checks (6 API, 26 devops,
1 dependency). The reused detectors run through their existing pipelines, so a
fix to `ts-unsafe-html-sink`, `py-pickle-load`, `asset/infra-iac-open-ingress`,
`devops/docker/root-user`, `devops/terraform/public-resource`,
`devops/terraform/wildcard-iam` or `devops/s3/public-bucket` reaches the
security domain without a second copy. The asset reuse resolves the type through
`assetTypeForPath` (the catalog matcher); the devops reuse runs
`analyzeInfraFiles` on the detected infra file and filters by the mapped rule id.

Overlap decisions (reviews F1/F2, D1 and the devops merge):

- Container root: `devops/docker/root-user` is the only detector; the own rule
  was removed.
- Public bucket: the devops grammars own `acl = "public-read"`/`public-read-write`
  (Terraform via `devops/terraform/public-resource`; S3/MinIO config via
  `devops/s3/public-bucket`). The own `security/public-storage-bucket` rule is
  restored only for forms the devops grammars do not parse: YAML `acl: public-read`,
  GCS `allUsers`, and CloudFormation `AccessControl: PublicRead`. Its surface
  excludes Terraform; it does not exclude `isS3File`, because the split is by
  grammar (`acl:` vs `acl =`), not by file. `sec-cloud-bucket-{defect,clean}`
  and `sec-cloud-tf-public-{defect,clean}` assert the exact id set, so a
  construct cannot yield two owners.
- Wildcard IAM: Terraform HCL `actions = ["*"]` is owned by
  `devops/terraform/wildcard-iam`. The own `security/iam-wildcard` owns quoted
  JSON `Action`/`Resource` — including `jsonencode({ ... "Action": "*" ... })`
  inside `.tf`. The grammars do not overlap; `sec-cloud-tf-wildcard-{defect,clean}`
  and `sec-cloud-tf-jsonencode-{defect,clean}` prove the split.
- Proxy TLS/headers/rate-limit/admin: the devops adapters are the only
  detectors; the security categories cite their ids.
- Open IaC ingress: `asset/infra-iac-open-ingress` remains the only
  `0.0.0.0/0` detector because the devops IaC adapter does not evaluate ingress
  CIDRs.
- Observability admin bind: no devops adapter evaluates Prometheus/Grafana bind
  addresses; it is `unchecked/observability-admin`, never clean.
- The category map and the doc list every cited id; the registry test resolves
  each one against its owning registry. The `.tf` corpus asserts exactly one
  owning id per construct.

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

Partial coverage for manual entries (D3): `manual/crypto-at-rest` is narrowed to
KMS-policy effectiveness because `devops/s3/no-encryption` covers the at-rest
flag; `manual/observability-alerting` is narrowed to alert routing/on-call
because `devops/prometheus/no-alerting` covers the presence of alerting rules.
`devops/s3/no-encryption` is MinIO-gated (it reads `MINIO_*` config); AWS SSE on
Terraform storage is covered by `devops/terraform/unencrypted-storage`.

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
