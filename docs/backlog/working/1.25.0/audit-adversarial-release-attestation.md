# Audit adversarial release attestation

## Контекст

Release-отчёт 1.24.0 печатает `Adversarial verification: not run`, пока не передан `--attestations`.
Механизм есть, но автоматически не наполняется, значит публичный отчёт не доказывает adversarial-проверку.

## Что делает

- Сделать adversarial-секцию штатной частью релиза: формат attestations (confirmed/rejected/unverified), генерация/подхват в `packaging/publish.sh` и CI.
- Если для confirmed-находок нет вердикта — явный провал или явная пометка, а не тихий «not run».
- Формат задокументирован и воспроизводим одной командой.

## Точки кода

- `packages/opencode/src/nocowboy/audit/release-report.ts`
- `scripts/audit-release-report.ts`
- `packages/opencode/src/nocowboy/audit/verify/*`
- `packaging/publish.sh`, `.github/workflows/`

## AC

- Отчёт содержит реальные confirmed/rejected/unverified для confirmed-находок.
- Одна команда релиза наполняет секцию без ручного флага (или с задокументированным дефолтом).
- Тест на пустые и заполненные attestations; формат описан в docs.

**Priority:** P1

**Version при импорте:** v1.25.0
