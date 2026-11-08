# DevOps audit domain

DevOps is project-dependent. This domain does not assume a stack: it detects
which tools a repository actually uses from manifests, file names, paths and
config content, then runs the matching adapter. A detected tool with no adapter
is reported as `unchecked` — never as a silent pass.

The domain is **20 adapters / 106 rules**. Every adapter ships a defect corpus and
a clean corpus; `shippedInfraRegistry()` refuses an adapter whose clean corpus
fires. The registry gate is part of `scripts/audit-conformance.ts`.

```
packages/opencode/src/nocowboy/audit/
  infra/
    types.ts                      InfraFile, InfraAdapter, conformance corpus
    rules.ts                      stable rule ids for every adapter
    checks.ts                     comment mask, brace blocks, finding builder
    detect.ts                     tool catalog + detection (files, content, deps)
    config-adapter.ts             table-driven adapter factory (match/require/unless)
    conformance.ts                defect/clean corpus runner + anchor checks
    registry.ts                   conformance-gated adapter registry
    validators.ts                 nginx -t / hadolint / kubeconform / actionlint probes
    index.ts                      detect → adapters → topology → coverage
    adapters/
      containers.ts               Dockerfile, Compose, .dockerignore
      kubernetes.ts               Kubernetes, Helm, Kustomize
      nginx.ts                    nginx
      traefik.ts                  Traefik static + dynamic config
      ci.ts                       GitHub Actions, GitLab CI, Jenkins, Drone, Woodpecker
      edge.ts                     Caddy, Envoy, HAProxy
      iac.ts                      Terraform, Ansible
      runtime.ts                  systemd
      datastores.ts               PostgreSQL, MySQL/MariaDB, Redis
      observability.ts            Prometheus, OpenTelemetry Collector
      secrets.ts                  Vault, SOPS
      cloud.ts                    Cloudflare, S3/MinIO
      topology.ts                 cross-service backups and plain-protocol links
  rules/devops.ts                 registry catalog, runner, `## DevOps` section
  semantic/devops.ts              semantic topology focus (SPOF/admin/backup/transport)
  capability.ts                   INFRA_FILE_NAMES / INFRA_EXTENSIONS / isInfraScopePath
```

Every rule is registered in `CORE_RULES` through the existing registry
(`(language, ruleId)` keyed, append-only, before the language packs) and emits
the unified `AuditFinding` with `language: "infra"`. Findings are `hypothesis`:
a config read proves the declaration, not the running system. No devops rule is
a hard merge gate — `registryDescriptor` strips the domain-only flag.

## Detection

Detection is a separate step from analysis. `detectInfraTools` matches file
names (`Dockerfile`, `Caddyfile`, `Jenkinsfile`, `Chart.yaml`, `my.cnf`,
`vault.hcl`, `wrangler.toml`, `.sops.yaml`, `.gitlab-ci.yml`, …), extensions
(`conf`, `cfg`, `cnf`, `tf`, `tfvars`, `service`, `timer`, `socket`, `cron`,
`hcl`, `ini`), paths (`.github/workflows/`, `.woodpecker/`, `roles/`,
`group_vars/`, `secrets/`) and structural content (`apiVersion` + `kind`,
`entryPoints` + `providers`, `static_resources` + `listeners`,
`scrape_configs`, `AWSTemplateFormatVersion`, collector pipelines, …). Data-store
clients are also detected from `package.json`, `requirements.txt`, `go.mod`,
`pyproject.toml`, `Cargo.toml`, `composer.json`, `Gemfile`.

Compose images accept a registry/repository prefix (`bitnami/postgresql`,
`bitnami/kafka`) and require the image name to end at a tag, digest or
delimiter, so `mongo-express` is not mistaken for `mongo`.

Detection false positives matter: they would hide a real gap behind an
`unchecked` line. Content rules therefore require a structural marker, not a
single word. An application file named `otel.ts` is not the OpenTelemetry
Collector; only `otel*.yml|json` or a collector pipeline is.

## Adapters and rules

| adapter | tool ids | rule groups |
|---|---|---|
| `docker` | `docker`, `compose` | base image tag, root user, healthcheck, build secrets, `.dockerignore`, privileged/host network, Docker socket, exposed data-store port |
| `kubernetes` | `kubernetes`, `helm`, `kustomize` | image tag, privileged, `runAsNonRoot`, resources, probes, literal env secret, hostPath, cluster-admin, wildcard RBAC, NetworkPolicy |
| `nginx` | `nginx` | TLS certificate, HTTPS redirect, admin location, security headers, deprecated TLS, single upstream, external plain HTTP, `client_max_body_size`, rate limit (`limit_req_zone`), timeouts (`proxy_read_timeout`/`send_timeout`) |
| `traefik` | `traefik` | insecure dashboard, dashboard exposure, HTTPS redirect, cert resolver, weak TLS, single backend, `insecureSkipVerify`, security headers middleware, `rateLimit` middleware, responding/forwarding timeouts |
| `ci` | `github-actions`, `gitlab-ci`, `jenkins`, `drone`, `woodpecker` | unpinned action, permissions, `pull_request_target`, script injection, plaintext secret, timeout, mutable image |
| `caddy` | `caddy` | plain HTTP site, exposed admin, missing HSTS, external plain HTTP, `rate_limit`, read/write/dial timeouts |
| `envoy` | `envoy` | exposed admin, missing TLS transport socket, missing security headers, missing timeout, missing `rate_limits` |
| `haproxy` | `haproxy` | `:443` without TLS, unauthenticated stats, missing timeouts, literal secret, missing `http-response set-header`, missing `stick-table` rate limit |
| `terraform` | `terraform` | public resource, wildcard IAM, unencrypted state, unencrypted storage, literal secret |
| `ansible` | `ansible` | literal secret, certificate verification disabled |
| `systemd` | `systemd` | root user, missing restart, no sandboxing, unbounded memory |
| `postgres` | `postgres` | `trust` auth, TLS disabled, public bind, MD5 hashing, missing TLS |
| `mysql` | `mysql` | no `require_secure_transport`, public bind, empty root password |
| `redis` | `redis` | no auth, protected mode off, public bind, no persistence |
| `prometheus` | `prometheus` | plain-HTTP scrape, literal credential, no alerting |
| `otel` | `otel` | insecure exporter, receiver without TLS, literal credential, no PII redaction |
| `vault` | `vault` | TLS disabled, public listener |
| `sops` | `sops` | creation rule without recipient, secrets file without SOPS metadata |
| `cloudflare` | `cloudflare` | literal token, plain-HTTP route |
| `s3` | `s3` | public bucket ACL, public policy, no encryption, literal credential |
| `topology` | detected data stores | missing backup, plain-protocol connection string |

### Duplicate ownership and the asset retirement

The asset domain (`rules/assets/*`) already had a generic proxy/Dockerfile/
Kubernetes/systemd detector set. Once the conformance-gated devops adapters
landed, the two families produced two verdicts for one defect. The resolution
is explicit:

- **Retired asset rules (14):** `asset/infra-base-image-unpinned`,
  `asset/infra-container-root`, `asset/infra-compose-privileged`,
  `asset/infra-compose-host-network`, `asset/infra-kubernetes-privileged`,
  `asset/infra-kubernetes-run-as-root`, `asset/infra-kubernetes-unpinned-image`,
  `asset/infra-proxy-no-tls`, `asset/infra-proxy-missing-headers`,
  `asset/infra-proxy-no-rate-limit`, `asset/infra-proxy-exposed-admin`,
  `asset/infra-iac-plaintext-secret`, `asset/infra-systemd-root`,
  `asset/infra-systemd-no-hardening`. The asset types `docker`, `nginx`,
  `traefik`, `caddy`, `envoy`, `haproxy` and `systemd` are removed from
  `ASSET_TYPES`; those files are owned by `audit/infra`.
- **Kept asset rules (5):** `asset/infra-compose-unpinned-image`,
  `asset/infra-kubernetes-host-namespace`, `asset/infra-iac-open-ingress`,
  `asset/infra-iac-privileged`, `asset/infra-observability-exposed-admin`.
  These have no devops equivalent and stay in the append-only core catalog.
- The two retired entries in `scripts/audit-assets-baseline.json` were removed
  by the canonical command, never by hand:
  `nocowboy audit baseline --assets --prune --id af_4c17... --id af_c491...
  --reason ... --owner nocowboy-core --expires 2027-06-30`.
  `scripts/audit-baseline-notes.json` carries the prune record with reason,
  owner and expiry; `bun scripts/audit-baseline-guard.ts` passes.
- The regression test “retired asset/infra rules do not duplicate a devops
  verdict” proves `nginx/good` and `traefik/good` have a single verdict and the
  Dockerfile base-image/root defects are reported only by `devops/docker/*`.
  On this repository the retired rules produce **0** findings and the devops
  adapter produces the 8 findings listed below.

The topology pass is the semantic part of the domain. It runs after the
adapters over the whole file set:

- **Missing backups** — a data store declared in Compose or a server config
  with no backup signal (`pg_dump`, `pg_basebackup`, `mysqldump`, `mongodump`,
  `redis-cli --rdb`, `barman`, `wal-g`, `restic`, `velero`, a `backup:` service)
  in any devops config.
- **No TLS between services** — a Compose/Kubernetes/env-example deployment
  config with `postgres://`/`postgresql://` without `sslmode=require`,
  `redis://` (not `rediss://`), `mongodb://` without `tls=true`, `mysql://`
  without `tls=true`/`ssl-mode=REQUIRED`, or `amqp://` (not `amqps://`).
- **SPOF** and **exposed admin** are proven inside the edge adapters: a
  single-backend nginx `upstream` / Traefik `loadBalancer`, and an
  unauthenticated status/admin location or dashboard router.

`semantic/devops.ts` adds the cross-file topology vocabulary to the existing
semantic prompt (rendered by `semantic/prompt.ts`): `topology-spof`,
`topology-admin`, `topology-backup`, `topology-transport`. The semantic pass is
the only place where the assembled topology is judged; it still produces
hypotheses validated by the adversarial verifier.

## Unsupported tools

Detected, with no adapter, and therefore `unchecked` (proved by
`fixtures/unchecked/`): Pulumi, CloudFormation, MongoDB, Kafka, RabbitMQ,
Grafana, Loki, Sealed Secrets, CDN (Fastly/CloudFront), supervisor and cron.

A tool with no adapter is emitted in **both** the coverage table
(`<tool> [unchecked] … (detected tool with no devops adapter)`) and the
`unchecked (detected, no adapter):` block of the report. It never appears as
`checked` and it never contributes a "clean" verdict.

## Evidence and validators

Every finding carries two evidence anchors:

1. `file:line — <observation>` (the exact config line that proves the defect);
2. `config check: <ruleId> (deterministic read of <file>)`.

Native validators are probed separately (`validators.ts`): `nginx -t -c …`,
`hadolint <Dockerfile>`, `kubeconform -strict -summary …`, `actionlint …`.
A validator runs only when its binary exists; its real exit code and captured
output are attached verbatim. When it is missing, the outcome is
`{ ran: false, reason: "not-installed" }` and the report says the deterministic
config check was used. No success message is ever synthesized. `terraform
validate` and `docker build` are not run by default (they need an initialized
worktree/daemon and can mutate state); those tools use the documented config
check.

## Report

`renderDevopsSection` emits `## DevOps` into the release/full report
(`release-report.ts`), built by `buildAuditReport`. The section is grouped by
tool:

- summary: detected/checked/unchecked tools, files, findings;
- coverage row per detected tool and per unused adapter;
- `unchecked (detected, no adapter):` with example files;
- `validators:` with real output or an honest reason;
- `findings (<n>):` grouped by adapter (`[docker]`, `[kubernetes]`, …), each with
  its evidence;
- `attestation required` for backup/restore, secret rotation and DR failover;
- `eligible` — rules whose adapter clean corpus is silent. They are **not** hard
  merge gates: promotion requires a shared clean-corpus case in
  `precision/policy.ts`.

## Conformance gate

`scripts/audit-conformance.ts` runs the language packs, the registry lint and
`runShippedInfraConformance()`. An adapter whose defect corpus is silent or
whose clean corpus fires fails the repository gate:

```
$ bun scripts/audit-conformance.ts
✅ conformance passed: 3 pack(s), 5 language adapter(s), 20 devops adapter(s), 259 registered rule(s)
```

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| nginx, traefik, Docker, Kubernetes and CI have adapters and fixtures | `test/nocowboy/audit/devops/devops.test.ts` → “adapters: defect and clean cases” loops `docker, kubernetes, nginx, traefik, caddy, envoy, haproxy, ci` over `fixtures/<adapter>/{bad,good}`; `runShippedInfraConformance()` returns `[]`; `shippedInfraRegistry().ids()` is exactly the 20 adapter ids |
| Every listed adapter detects its tool and fires on its defect corpus | “every adapter detects its tool and fires on its defect corpus” builds a temp project from each adapter’s `conformance.defect`, runs `runDevopsAudit`, asserts the tool is `checked` and findings are non-empty |
| A tool without an adapter is explicitly `unchecked` | “the unsupported fixture lists every detected tool as unchecked” → `fixtures/unchecked/` detects pulumi, cloudformation, mongo, kafka, rabbitmq, grafana, loki, sealed-secrets, cdn, supervisor, cron; each is `unchecked` and `unsupported`; findings are empty. “a Pulumi-only repository is reported unchecked, not as a pass” asserts the rendered block |
| Evidence carries `file:line` and a real check | “every finding anchors to path:line and names the config check” asserts `<path>:<line> — ` plus `config check: <ruleId> (deterministic read of <path>)`; “validators are never fabricated” proves a missing binary yields `not-installed` with no `output`; “a real validator run captures the command output verbatim”; “a validator that cannot spawn is reported, not guessed” |
| Report has a devops section per tool | “report section” renders `## DevOps`, `tools:`, `docker [checked]`, `kubernetes [checked]`, `pulumi [unchecked]`, `[docker]`/`[kubernetes]` groups, the unchecked block, all attestation ids and `validators: not probed` for the in-memory seam; `release-report.test.ts` requires `## DevOps` in the release artifact |
| Rate limit and timeout are covered for the edge family | `fixtures/nginx/{bad,good}` and the traefik/Caddy/Envoy/HAProxy conformance corpora include `limit_req_zone`/`rateLimit`/`rate_limit`/`rate_limits`/`stick-table` and the matching timeout markers; the “adapters: defect and clean cases” map asserts the nginx/traefik rules |
| A duplicate defect never yields two verdicts | “retired asset/infra rules do not duplicate a devops verdict” plus the kept/retired split above; `runAssetAudit` on `nginx/good`, `traefik/good` and the Dockerfile fixture has no retired `asset/infra-*` finding |
| Tests cover detection, clean and unchecked | “tool detection” covers each required family, all five CI tools, Helm/Kustomize routing and data-store clients; “every adapter detects its tool …” covers the 20 adapters; conformance asserts every clean corpus is silent; the unchecked fixture and Pulumi-only test cover unchecked; “the filesystem walker reads uncommon infra file names” proves `my.cnf` is read |
| Deterministic, no network | Every adapter is a pure text read; `runShippedInfraConformance` runs the in-memory corpora; the runtime test asserts the repository scan stays under 30 s. Validators are optional, local, and never network-bound |

## Verification (real output)

```
$ cd packages/opencode && bun run typecheck
$ tsgo --noEmit
typecheck exit=0

$ cd packages/opencode && bun run script/test-runner.ts nocowboy/audit
...
55 files | 55 passed | 0 failed | 0 flaky | 44.3s

$ bun scripts/audit-conformance.ts
✅ conformance passed: 3 pack(s), 5 language adapter(s), 20 devops adapter(s), 259 registered rule(s)

$ bun scripts/audit-baseline-guard.ts
audit baseline guard: OK (no entries dropped for files invisible to this tree)

$ git diff --stat 95757f868f..HEAD -- scripts/audit-assets-baseline.json
 scripts/audit-assets-baseline.json | 10 ----------
 1 file changed, 10 deletions(-)
```

Self-application on this repository (`runDevopsAudit(repoRoot)`):

```
devops: 2 tool(s) detected, 2 checked, 0 unchecked, 2 file(s), 8 finding(s)
tools:
  docker [checked] 1 file(s), 4 finding(s)
  github-actions [checked] 1 file(s), 4 finding(s)
findings:
  devops/docker/latest-tag packages/opencode/Dockerfile:1
  devops/docker/root-user packages/opencode/Dockerfile:1
  devops/docker/missing-healthcheck packages/opencode/Dockerfile:1
  devops/docker/missing-dockerignore packages/opencode/Dockerfile:1
  devops/ci/unpinned-action .github/workflows/audit-merge-gate.yml:35
  devops/ci/unpinned-action .github/workflows/audit-merge-gate.yml:39
  devops/ci/broad-permissions .github/workflows/audit-merge-gate.yml:1
  devops/ci/missing-timeout .github/workflows/audit-merge-gate.yml:1
```

The repository has no devops config the audit cannot read, so its unsupported
list is empty; the `unchecked` fixture proves the path for every tool without
an adapter. All eight findings are hypothesis findings, not merge gates.
