# Audit release verifier wiring

## Контекст

`audit verify` и `--attestations` уже существуют (`cli/cmd/audit.ts:571-575`, `verify/verifier.ts`),
`release-report.ts` уже парсит attestations и печатает confirmed/rejected/unverified.
Секция «not run» появляется потому, что `packaging/publish.sh` не вызывает verify и не передаёт файл.
Это не новая функциональность, а проводка уже готового механизма.

## Что делает

- Release path запускает `audit verify` до генерации отчёта и передаёт attestations в `audit release-report`.
- Если для confirmed-находок нет вердикта — релиз падает или отчёт явно помечает это, а не тихо печатает «not run».
- Формат attestation-файла задокументирован и воспроизводим одной командой.

## Точки кода

- `packaging/publish.sh`
- `scripts/audit-release-report.ts`
- `packages/opencode/src/cli/cmd/audit.ts` (`verify`, `release-report`)
- `packages/opencode/src/nocowboy/audit/release-report.ts`
- `.github/workflows/`

## AC

- Release-отчёт содержит реальные confirmed/rejected/unverified для confirmed-находок.
- Одна команда релиза наполняет секцию; ручной флаг не обязателен.
- Тест на пустые и заполненные attestations; формат описан в docs.

**Priority:** P2

**Version при импорте:** v1.25.0
