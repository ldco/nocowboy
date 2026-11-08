# Audit deps vulns

> Релиз v1.26.0. Зависимости — это supply chain, а не только «есть ли CVE».

## Контекст

Аудита зависимостей нет. Нужны CVE, лицензии, SBOM, provenance/подписи, typosquatting, целостность lockfile,
транзитивные, неиспользуемые, peer, runtime vs dev, base images, pinned CI actions.

## Что делает

- Парсит lockfile/manifest: npm/bun, pip/uv, go.mod, Cargo, composer, gem, NuGet, Maven/Gradle.
- Сверяет с advisory-снимком (offline) и опционально онлайн-базой; CVE/severity.
- Лицензии (запрещённые/несовместимые), outdated, unused, дубликаты, peer-конфликты.
- Supply chain: целостность lockfile, typosquatting, неподписанные/непроверенные источники, unpinned base images/actions.
- SBOM (CycloneDX/SPDX) как артефакт; baseline и отчёт.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/deps/*`
- парсеры lockfile, advisory snapshot, CLI, registry, baseline
- тесты с фикстурными lockfile

## AC

- Известная уязвимая версия находится; чистый lockfile — без находок.
- Offline работает; онлайн опционален.
- Лицензии/SBOM/typosquatting/pinned actions проверяются.
- Отчёт: deps-секция с CVE/severity/evidence; тесты на offline и clean.

**Priority:** P1

**Version при импорте:** v1.26.0
