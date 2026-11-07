# Audit scope non-code assets

## Контекст

`NON_CODE_EXTENSIONS` (`capability.ts:112-125`) исключает из аудита css, html, json, md, yaml.
Значит стили, дизайн, конфиги, DevOps и документация невидимы по построению — «полный аудит» физически
не может их найти. Это открывает scope для 1.26/1.27, не добавляя LLM.

## Что делает

- Добавляет в audit scope ассеты с детерминированными детекторами:
  CSS (hardcoded colors/spacing, `!important`, z-index, unused selectors, design tokens),
  HTML (a11y basics: alt/aria/labels, inline handlers),
  JSON/YAML (config drift, secrets, CI permissions, package scripts),
  MD (broken links, stale references),
  Dockerfile/CI, docker-compose, Kubernetes/Helm, nginx/traefik/Caddy/Envoy/HAProxy, Terraform/Ansible, systemd, observability configs (base image pinning, root, TLS, headers, rate limit, permissions, exposed admin, reproducibility),
  SQL (destructive migrations, missing indexes — базово),
  framework manifests (next.config, svelte.config, nuxt.config, vite.config, astro.config, remix.config, pyproject, go.mod, Cargo.toml, pom.xml, composer.json, Gemfile, .csproj) — как сигналы для StackPack-детекции в 1.26.
- Тип без детектора — явно `unchecked`, никогда `clean`.

## Точки кода

- `packages/opencode/src/nocowboy/audit/capability.ts`
- `packages/opencode/src/nocowboy/audit/languages/catalog.ts`
- новые `packages/opencode/src/nocowboy/audit/rules/*`
- `packages/opencode/src/nocowboy/audit/registry.ts`
- тесты в `test/nocowboy/audit/`

## AC

- Для каждого типа есть минимум один детектор и fixture bad/good.
- Тип без детектора попадает в unchecked, не в clean.
- Ни один ассет не игнорируется молча; scope-тест перечисляет типы, включая infra-конфиги (nginx/traefik/k8s/terraform).
- Полный прогон остаётся < разумного времени; результаты в общем отчёте.

**Priority:** P1

**Version при импорте:** v1.25.0
