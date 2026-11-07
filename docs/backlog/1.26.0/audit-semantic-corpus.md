# Audit semantic corpus

> Релиз v1.26.0. Цель: измерить качество LLM-находок до того, как им доверять.

## Контекст

Precision-корпус (31 кейс) существует только для детерминированных правил. LLM-находки идут в hypothesis
и проверяются verifier'ом, но их FP/FN не измерены. Без корпуса «LLM-ревью» — вера, а не инженерия.

## Что делает

- Корпус по доменам: clean-кейсы (эталонные проекты/сниппеты) и defect-кейсы с известным багом.
- Прогоняет semantic-агент + verifier; считает FPSR/DER/ADR; сохраняет тренд.
- Гейт: домен/правило с FP > 0 не становится blocking; promotion только с corpus-доказательством.
- Регрессионный suite: новый промпт/модель не должен ухудшать метрики.

## Точки кода

- `packages/opencode/src/nocowboy/audit/precision/*`
- `packages/opencode/src/nocowboy/audit/metrics/*`
- фикстуры корпуса, `test/nocowboy/audit/precision/`

## AC

- Корпус прогоняется одной командой; метрики сохраняются.
- Known FP fixture ловится; clean-кейсы не дают confirmed.
- FP > 0 блокирует promotion; тренд доступен.
- Тест на регресс метрик.

**Priority:** P1

**Version при импорте:** v1.26.0
