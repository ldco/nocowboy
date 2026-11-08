/**
 * Stable rule ids for the devops domain.
 *
 * The registry keys rules by `(language, ruleId)` and the language is `infra`
 * for every devops rule. Ids are grouped by adapter so a finding can be mapped
 * back to the tool family that produced it (`devops/docker/...`, `devops/ci/...`).
 */

export const INFRA_LANGUAGE = "infra"
export const INFRA_RULE_VERSION = "1.0.0"
export const INFRA_REPRO = "nocowboy audit devops"

export const INFRA_RULE_IDS = {
  docker: {
    latestTag: "devops/docker/latest-tag",
    rootUser: "devops/docker/root-user",
    missingHealthcheck: "devops/docker/missing-healthcheck",
    secretInBuild: "devops/docker/secret-in-build",
    missingDockerignore: "devops/docker/missing-dockerignore",
    dockerignoreIncomplete: "devops/docker/dockerignore-incomplete",
    privilegedContainer: "devops/docker/privileged-container",
    hostNetwork: "devops/docker/host-network",
    exposedServicePort: "devops/docker/exposed-service-port",
    dockerSocketMount: "devops/docker/docker-socket-mount",
  },
  kubernetes: {
    latestTag: "devops/kubernetes/latest-tag",
    privilegedContainer: "devops/kubernetes/privileged-container",
    runAsRoot: "devops/kubernetes/run-as-root",
    missingResources: "devops/kubernetes/missing-resources",
    missingProbes: "devops/kubernetes/missing-probes",
    secretInEnv: "devops/kubernetes/secret-in-env",
    hostPath: "devops/kubernetes/hostpath-volume",
    clusterAdminBinding: "devops/kubernetes/cluster-admin-binding",
    wildcardRbac: "devops/kubernetes/wildcard-rbac",
    missingNetworkPolicy: "devops/kubernetes/missing-network-policy",
  },
  nginx: {
    missingTls: "devops/nginx/missing-tls",
    missingTlsRedirect: "devops/nginx/missing-tls-redirect",
    exposedAdmin: "devops/nginx/exposed-admin",
    missingSecurityHeaders: "devops/nginx/missing-security-headers",
    deprecatedTls: "devops/nginx/deprecated-tls",
    upstreamSingle: "devops/nginx/upstream-single",
    proxyPassInsecure: "devops/nginx/proxy-pass-insecure",
    missingClientMaxBody: "devops/nginx/missing-client-max-body",
    noRateLimit: "devops/nginx/no-rate-limit",
    noTimeout: "devops/nginx/no-timeout",
  },
  traefik: {
    insecureDashboard: "devops/traefik/insecure-dashboard",
    dashboardExposed: "devops/traefik/dashboard-exposed",
    missingTlsRedirect: "devops/traefik/missing-tls-redirect",
    noCertResolver: "devops/traefik/no-cert-resolver",
    weakTls: "devops/traefik/weak-tls",
    singleReplica: "devops/traefik/single-replica",
    insecureSkipVerify: "devops/traefik/insecure-skip-verify",
    missingSecurityHeaders: "devops/traefik/missing-security-headers",
    noRateLimit: "devops/traefik/no-rate-limit",
    noTimeout: "devops/traefik/no-timeout",
  },
  ci: {
    unpinnedAction: "devops/ci/unpinned-action",
    broadPermissions: "devops/ci/broad-permissions",
    pullRequestTarget: "devops/ci/pull-request-target",
    scriptInjection: "devops/ci/script-injection",
    plaintextSecret: "devops/ci/plaintext-secret",
    missingTimeout: "devops/ci/missing-timeout",
    latestImage: "devops/ci/latest-image",
  },
  caddy: {
    plainHttp: "devops/caddy/plain-http",
    exposedAdmin: "devops/caddy/exposed-admin",
    missingSecurityHeaders: "devops/caddy/missing-security-headers",
    proxyInsecure: "devops/caddy/proxy-insecure",
    noRateLimit: "devops/caddy/no-rate-limit",
    noTimeout: "devops/caddy/no-timeout",
  },
  envoy: {
    missingTls: "devops/envoy/missing-tls",
    adminExposed: "devops/envoy/admin-exposed",
    missingSecurityHeaders: "devops/envoy/missing-security-headers",
    missingTimeout: "devops/envoy/missing-timeout",
    noRateLimit: "devops/envoy/no-rate-limit",
  },
  haproxy: {
    missingTls: "devops/haproxy/missing-tls",
    exposedStats: "devops/haproxy/exposed-stats",
    missingTimeout: "devops/haproxy/missing-timeout",
    plaintextSecret: "devops/haproxy/plaintext-secret",
    missingSecurityHeaders: "devops/haproxy/missing-security-headers",
    noRateLimit: "devops/haproxy/no-rate-limit",
  },
  terraform: {
    publicResource: "devops/terraform/public-resource",
    wildcardIam: "devops/terraform/wildcard-iam",
    unencryptedState: "devops/terraform/unencrypted-state",
    unencryptedStorage: "devops/terraform/unencrypted-storage",
    plaintextSecret: "devops/terraform/plaintext-secret",
  },
  ansible: {
    plaintextSecret: "devops/ansible/plaintext-secret",
    tlsVerifyDisabled: "devops/ansible/tls-verify-disabled",
  },
  systemd: {
    rootUser: "devops/systemd/root-user",
    missingRestart: "devops/systemd/missing-restart",
    noHardening: "devops/systemd/no-hardening",
    unboundedMemory: "devops/systemd/unbounded-memory",
  },
  postgres: {
    trustAuth: "devops/postgres/trust-auth",
    sslDisabled: "devops/postgres/ssl-disabled",
    publicBind: "devops/postgres/public-bind",
    weakPasswordEncryption: "devops/postgres/weak-password-encryption",
    missingSsl: "devops/postgres/missing-ssl",
  },
  mysql: {
    noTls: "devops/mysql/no-tls",
    publicBind: "devops/mysql/public-bind",
    allowEmptyPassword: "devops/mysql/allow-empty-password",
  },
  redis: {
    noAuth: "devops/redis/no-auth",
    protectedModeOff: "devops/redis/protected-mode-off",
    publicBind: "devops/redis/public-bind",
    noPersistence: "devops/redis/no-persistence",
  },
  prometheus: {
    plainHttpScrape: "devops/prometheus/plain-http-scrape",
    literalSecret: "devops/prometheus/literal-secret",
    noAlerting: "devops/prometheus/no-alerting",
  },
  otel: {
    insecureExporter: "devops/otel/insecure-exporter",
    missingReceiverTls: "devops/otel/missing-receiver-tls",
    literalSecret: "devops/otel/literal-secret",
    noPiiRedaction: "devops/otel/no-pii-redaction",
  },
  vault: {
    tlsDisabled: "devops/vault/tls-disabled",
    publicListener: "devops/vault/public-listener",
  },
  sops: {
    noRecipient: "devops/sops/no-recipient",
    plaintextSecret: "devops/sops/plaintext-secret",
  },
  cloudflare: {
    plaintextSecret: "devops/cloudflare/plaintext-secret",
    plainHttpRoute: "devops/cloudflare/plain-http-route",
  },
  s3: {
    publicBucket: "devops/s3/public-bucket",
    publicPolicy: "devops/s3/public-policy",
    noEncryption: "devops/s3/no-encryption",
    plaintextSecret: "devops/s3/plaintext-secret",
  },
  topology: {
    missingBackup: "devops/topology/missing-backup",
    insecureConnectionString: "devops/topology/insecure-connection-string",
  },
} as const
