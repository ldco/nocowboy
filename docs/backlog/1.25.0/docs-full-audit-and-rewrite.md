# Docs full audit and rewrite

> Релиз v1.25.0. Документация — часть продукта; сейчас в ней много устаревшего и противоречивого.

## Контекст

В репозитории **537 markdown-файлов**: 307 feature-доков, `docs/reference/*`, `docs/guides/*`, `docs/adr/*`,
`docs/archive/*`, `README.md`, `AGENTS.md`, package READMEs. Часть — сгенерирована (`ROADMAP.md`, `CHANGELOG.md`,
feature-доки), часть — ручная. Уже видны устаревшие ссылки (Kilo, старые версии, superseded-claims), а
`docs/reference/competitive-analysis.md` датирован 2026-06-24 и частично опровергнут кодом.
`docs/что-такое-ноковбой.md` — исторический текст от 14 июля 2026. Нет одного канонического индекса,
который говорит, что актуально, что историческое, а что сгенерировано.

## Что делает

- **Инвентаризация:** каждый `.md` классифицируется: canonical / reference / guide / feature / adr / historical /
  archive / generated. Для каждого — владелец, дата, источник истины.
- **Freshness-аудит:** проверка утверждений против кода (пути, команды, версии, фичи); всё, что не подтверждается,
  помечается `superseded`/`stale` и переписывается или архивируется.
- **Переписывание:** единый `docs/README.md` как индекс; убрать дубли и противоречия; обновить `PRINCIPLES.md`,
  `TAB_ARCHITECTURE.md`, `known-issues.md`, reference/guides; русский/английский — осознанно, не смесь.
- **Generated vs hand-written:** `ROADMAP.md`, `CHANGELOG.md`, feature-доки — только генерация; ручные правки запрещены.
- **Гейт:** проверить ссылки, code anchors, версии, `docs:check`; «as of» дата; утверждение без якоря — `ADVISORY`.

## Точки кода

- `docs/**`, `README.md`, `AGENTS.md`, `packages/*/README.md`
- `docs/README.md`, `docs/PRINCIPLES.md`, `docs/reference/competitive-analysis.md`, `docs/что-такое-ноковбой.md`
- `scripts/generate-docs.ts`, `scripts/generate-feature-docs.ts`, `scripts/check-doc-entrypoints.*` (если есть)
- `docs:check` / `bun run docs:gen --check`

## AC

- Есть инвентаризация всех 537 доков с классификацией и владельцем.
- Каждое устаревшее утверждение либо переписано по коду, либо помечено `superseded`/архивировано.
- Один канонический `docs/README.md`; дубли и противоречия устранены.
- Сгенерированные доки не правятся руками; `docs:check` зелёный.
- Ссылки и code anchors валидны; версия и «as of» даты корректны.
- Русский и английский разделены осознанно; нет смеси в одном документе без причины.

**Priority:** P1

**Version при импорте:** v1.25.0
