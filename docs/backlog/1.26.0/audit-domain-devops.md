# Audit domain devops

> Релиз v1.26.0. DevOps/конфиги сейчас вне аудита.

## Контекст

Dockerfile/CI/IaC/config исключены из scope (`NON_CODE_EXTENSIONS`) или не имеют правил. Для «полного аудита»
это дыра: root-контейнеры, плавающие теги, секреты в CI, широкие permissions.

## Что делает

- Dockerfile: pinned base image, non-root, multi-stage, cache, secrets, healthcheck.
- CI: permissions, pinned actions, secrets, кэш, reproducibility, обязательные проверки.
- IaC/config: env drift, опасно широкие права, публичные бакеты/порты.
- Детерминированные правила; явный unchecked для неподдержанных форматов.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/rules/devops.ts`
- `capability.ts` (scope)
- тесты и фикстуры

## AC

- Dockerfile/CI defect-кейсы ловятся; clean-кейсы без FP.
- Неподдержанный формат — unchecked, не clean.
- Отчёт: devops-секция.
- Тесты на каждый класс.

**Priority:** P1

**Version при импорте:** v1.26.0
