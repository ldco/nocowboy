/**
 * The shipped devops adapter catalog.
 *
 * Append-only: a new adapter is added here and registered by
 * `shippedInfraRegistry`, which runs its conformance corpus before accepting it.
 */

import type { InfraAdapter } from "../types"
import { DOCKER_ADAPTER } from "./containers"
import { KUBERNETES_ADAPTER } from "./kubernetes"
import { NGINX_ADAPTER } from "./nginx"
import { TRAEFIK_ADAPTER } from "./traefik"
import { CI_ADAPTER } from "./ci"
import { CADDY_ADAPTER, ENVOY_ADAPTER, HAPROXY_ADAPTER } from "./edge"
import { TERRAFORM_ADAPTER, ANSIBLE_ADAPTER } from "./iac"
import { SYSTEMD_ADAPTER } from "./runtime"
import { POSTGRES_ADAPTER, MYSQL_ADAPTER, REDIS_ADAPTER } from "./datastores"
import { PROMETHEUS_ADAPTER, OTEL_ADAPTER } from "./observability"
import { VAULT_ADAPTER, SOPS_ADAPTER } from "./secrets"
import { CLOUDFLARE_ADAPTER, S3_ADAPTER } from "./cloud"

export {
  DOCKER_ADAPTER,
  KUBERNETES_ADAPTER,
  NGINX_ADAPTER,
  TRAEFIK_ADAPTER,
  CI_ADAPTER,
  CADDY_ADAPTER,
  ENVOY_ADAPTER,
  HAPROXY_ADAPTER,
  TERRAFORM_ADAPTER,
  ANSIBLE_ADAPTER,
  SYSTEMD_ADAPTER,
  POSTGRES_ADAPTER,
  MYSQL_ADAPTER,
  REDIS_ADAPTER,
  PROMETHEUS_ADAPTER,
  OTEL_ADAPTER,
  VAULT_ADAPTER,
  SOPS_ADAPTER,
  CLOUDFLARE_ADAPTER,
  S3_ADAPTER,
}

export const INFRA_ADAPTERS: readonly InfraAdapter[] = [
  DOCKER_ADAPTER,
  KUBERNETES_ADAPTER,
  NGINX_ADAPTER,
  TRAEFIK_ADAPTER,
  CI_ADAPTER,
  CADDY_ADAPTER,
  ENVOY_ADAPTER,
  HAPROXY_ADAPTER,
  TERRAFORM_ADAPTER,
  ANSIBLE_ADAPTER,
  SYSTEMD_ADAPTER,
  POSTGRES_ADAPTER,
  MYSQL_ADAPTER,
  REDIS_ADAPTER,
  PROMETHEUS_ADAPTER,
  OTEL_ADAPTER,
  VAULT_ADAPTER,
  SOPS_ADAPTER,
  CLOUDFLARE_ADAPTER,
  S3_ADAPTER,
]
