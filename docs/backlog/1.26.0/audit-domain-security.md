# Audit domain security

> Релиз v1.26.0. Security — не шесть пунктов, а полная дисциплина. Список ниже — база, а не «всё».
> Это **web-профиль** универсального столпа Secure; CLI/TUI/MCP/desktop-проверки живут в `audit-domain-rise-architecture` и профилях.

## Контекст

Сейчас security — это отдельные правила (secrets, unsafe html, eval, Python sinks). Этого мало: нет authn/authz,
session/JWT/OAuth, CSRF/CORS, SSRF, XXE, deserialization, file upload, business logic, API abuse, cloud/IAM,
supply chain, security headers, PII в логах, threat model. Опираемся на **OWASP ASVS 5.0**, OWASP Top 10,
CWE/SANS Top 25, NIST SSDF; для РФ — связка с `audit-domain-legal-fz152`.

## Что проверяем (чеклист домена)

- **Authentication:** password policy, hashing (argon2/bcrypt/scrypt), MFA, lockout/credential stuffing, reset, email verify, session fixation.
- **Authorization:** RBAC/ABAC, IDOR/BOLA, tenant isolation, admin endpoints, object/function-level checks, privilege escalation.
- **Session & tokens:** cookie flags (HttpOnly/Secure/SameSite), CSRF, JWT (alg, exp, aud/iss, rotation), OAuth/OIDC (PKCE/state/redirect URI), refresh/revocation, logout.
- **Input/output:** SQLi/NoSQLi, command injection, SSTI, XSS (stored/reflected/DOM), sanitization, header/log/CSV injection, path traversal, file upload, XXE, insecure deserialization, prototype pollution.
- **SSRF/network:** allowlists, metadata endpoints (169.254.169.254), redirects, DNS rebinding, egress.
- **Crypto:** TLS/cert validation, weak algorithms, key management, CSPRNG, encryption at rest, secrets in code/env/logs, rotation.
- **API:** rate limiting, pagination limits, mass assignment, excessive data exposure, GraphQL depth/introspection, webhook signatures, idempotency, CORS, content-type, versioning.
- **Business logic:** race/TOCTOU, negative quantities, coupon abuse, workflow bypass, price manipulation, idempotency.
- **Files/media:** type/size/content, storage isolation, antivirus, image processing, zip bombs.
- **Cloud/infra:** IAM least privilege, public buckets, security groups, metadata, KMS/Vault, container security (root/caps/seccomp), SBOM, pinned deps, CI secrets.
- **Data protection:** PII в логах, encryption, retention, backup, deletion, masking, multi-tenancy.
- **Observability/incident:** audit logs, tamper-proof, alerting, error/stack leakage, debug endpoints.
- **Config:** security headers (CSP/HSTS/X-Frame-Options), debug mode, default creds, admin panels, CORS.
- **Threat model:** trust boundaries, STRIDE, attack surface, auth flows.

## Как проверяем

- **Детерминированно:** secrets, опасные sinks, headers/cookies, debug, default creds, dependency CVEs, конфиги.
- **Semantic:** authz-логика, IDOR, business logic, SSRF, race, deserialization, data flow, threat model.
- **Вручную (attestation):** пентест, cloud IAM review, threat model sign-off — с witness/датой.

## Точки кода

- `packages/opencode/src/nocowboy/audit/rules/unsafe.ts`, `rules/contract.ts`
- `packages/opencode/src/nocowboy/audit/semantic/*`, `verify/*`
- корпус `packages/opencode/test/nocowboy/audit/precision/` (ASVS/CWE-кейсы)

## AC

- Корпус покрывает ASVS-категории выше: defect-кейсы ловятся, clean-кейсы без FP.
- Находки несут ASVS/CWE id, severity, evidence, repro.
- Blocking только для правил с FP=0; остальное — hypothesis/manual.
- Отчёт: security-секция с покрытием по категориям и явными unchecked.
- Тест на каждую категорию; ни одна не «clean» без проверки.

**Priority:** P1

**Version при импорте:** v1.26.0
