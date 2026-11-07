# Adapter conformance: один каталог и обязательный conformance suite

## Контекст
Language packs и адаптеры — самые хрупкие места: unanchored matchers ловят комментарии/строки, часть паков не подключена к полному прогону, добавление пака может молча пропустить язык.

## Что делает
- Единый каталог: язык → detection, parser capabilities, adapters, rules, coverage.
- Conformance suite на каждый пак/адаптер: detection (manifest+extension), parse/definitions/calls, bad/good fixture каждого правила, unsupported coverage.
- Rule registry lint: `(language, ruleId)`, semver, scope, fixtures exist, no silent skip.
- Добавление пака/адаптера без conformance suite не проходит CI.

## Точки кода
- `audit/languages/*`, `audit/capability.ts`, `audit/registry.ts`
- `packages/opencode/test/nocowboy/audit/languages/`, `test/nocowboy/audit/contract/`, `test/nocowboy/audit/boundary/`

## AC
- Каждый пак/адаптер проходит conformance suite.
- Пак без fixtures/правил не регистрируется.
- Unsupported coverage явное, не silent.
- Registry lint ловит дубли/невалидный semver.
- CI-гейт на новый пак.

**Priority:** P1
**Version при импорте:** v1.24.0
