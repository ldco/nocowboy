# Audit domain devops

> Релиз v1.26.0. DevOps — проектно-зависимый домен: не предполагаем стек, а детектируем инструменты.

## Контекст

Dockerfile/CI — это только начало. В проекте могут быть nginx, traefik, Caddy, Envoy, HAProxy, Kubernetes/Helm,
Terraform/Ansible, systemd, Postgres/MySQL/Redis/Mongo, Kafka/RabbitMQ, Prometheus/Grafana/Loki, Vault, S3/MinIO,
Cloudflare и другое. Проверять «вообще DevOps» одним списком нельзя — нужен **реестр адаптеров**.

## Что делает

- Детектирует инструменты по манифестам/файлам/конфигам.
- Для каждого найденного — адаптер с правилами и conformance-fixture:
  - **Контейнеры:** Dockerfile, compose, .dockerignore (root, latest, secrets, caps, healthcheck, multi-stage).
  - **Kubernetes/Helm/Kustomize:** securityContext, PodSecurity, resources, probes, network policies, secrets, RBAC, pull policy.
  - **Edge/proxy:** nginx, traefik, Caddy, Envoy, HAProxy — TLS, headers, rate limit, timeouts, upstreams, exposed admin, `client_max_body_size`, auth.
  - **IaC:** Terraform/Pulumi/Ansible/CloudFormation — state encryption, public resources, IAM, drift.
  - **CI/CD:** GitHub Actions, GitLab CI, Jenkins, Drone, Woodpecker — pinned actions, permissions, secrets, cache, artifacts, required checks.
  - **Runtime:** systemd/supervisor/cron — user, restart, limits.
  - **Данные:** Postgres/MySQL/Redis/Mongo/Kafka/RabbitMQ — auth, TLS, persistence, backups, exposure.
  - **Наблюдаемость:** Prometheus/Grafana/Loki/OTel — retention, PII, alerting.
  - **Секреты:** Vault/SOPS/SealedSecrets — rotation, access.
  - **Cloud/edge:** Cloudflare, S3/MinIO, CDN — public access, TLS, WAF.
- Инструмент без адаптера — **unchecked**, не clean.
- Детерминированные конфиг-правила + semantic-ревью топологии (SPOF, открытый admin, нет бэкапов, нет TLS между сервисами).

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/rules/devops.ts`
- реестр адаптеров `audit/infra/*` (по образцу language packs/conformance)
- `capability.ts` (scope), тесты и фикстуры good/bad на каждый адаптер

## AC

- Минимум nginx, traefik, Docker, Kubernetes, CI покрыты адаптерами и фикстурами.
- Инструмент без адаптера явно unchecked; молчаливого clean нет.
- Evidence: `file:line`, `nginx -t` / `docker build` / `terraform validate` / конфиг-проверка.
- Отчёт: devops-секция по инструментам.
- Тест на детекцию, на clean-кейс и на unchecked.

**Priority:** P1

**Version при импорте:** v1.26.0
