# Harness audit button on the control panel

> Релиз v1.29.0 (P1). Кнопка **Audit** в панели управления промпта: запуск проектного аудита вручную сразу после «finish roadmap», чтобы после каждого прогона проверять проект целиком и ловить поломки в тот же день, а не через релиз.

## Контекст

Идея фичи `audit-button` (v1.25.0, merged `c8396002a3`) была именно в кнопке, но её AC был записан как «**Кнопка**/`/audit` запускает аудит» — дизъюнкция позволила закрыть пункт палитровой командой. В результате сегодня у аудита четыре входа и ни одного в панели:

- палитра команд: `project.audit` («Run the project audit», категория System) и `audit.triage`;
- `/project-audit` (канонический) и `/audit` (deprecated-алиас);
- `/completion-audit` — отдельный аудит merged-транка;
- CLI `audit full --report` и авто-отчёт после completion-audit.

Панель управления — `NocowboyToolbar` (`packages/opencode/src/nocowboy/components/prompt-toolbar.tsx`), общая для домашнего экрана и сессии: сейчас она рендерит Yolo, Commit, Import backlog и RunControl (flag/play/stop). Кнопки аудита в ней нет.

Почему это важно именно в панели: прогон roadmap заканчивается там же, где начинается следующий (`finish roadmap` → `completion-audit` → `merged` → `done`). Ручной аудит всего проекта после прогона — единственная дешёвая точка, где расхождение «фича done, а поведение сломано» ещё видно до следующего релиза. Палитра для этого слишком дорога: три нажатия и память о том, как действие называется.

Всё нужное для кнопки уже есть, нового механизма не требуется:

- `launchAutopilot` (`packages/opencode/src/nocowboy/cli/cmd/tui/component/autopilot-row.tsx:98`) уже принимает `command: "project-audit"`, знает label «Project audit» и текст ошибки;
- палитровое действие `project.audit` (`app.tsx:709-721`) вызывает ровно этот путь с `createSession` и тостом `audit.runStarted`;
- `LaunchButton` (`prompt-toolbar.tsx:26-120`) — готовый компонент: иконка, hint, pending/stop, `successMessage`, `disabled`/`disabledHint`, `onDone`.

## Что делает

1. **Кнопка Audit в `NocowboyToolbar`** — `LaunchButton` с `command="project-audit"`, тем же `createSession` и тем же `launchAutopilot`, что у палитры (оба входа не должны расходиться). Позиция: после Commit, перед Import backlog — аудит относится к группе «качество», рядом с коммитом.
2. **Доступность.** Выключена, пока идёт turn (`busy()`), и пока активен roadmap-прогон (`RunControl` в состоянии play/stop) — аудит полузаписанного дерева бессмысленен и опасен. В остальное время доступна: аудит полезен и перед релизом, не только после прогона. Для обоих запретов — `disabledHint`, который объясняет причину, а не молчит.
3. **Иконка.** У существующих кнопок глифы из `packages/opencode/src/nocowboy/icons.ts` (`commit`, `fileImport`, `flag`, `play`, `stopSquare`). Для аудита добавить отдельный глиф `audit` в реестр `icons` (или осознанно переиспользовать `search` — но тогда это должно быть записано в комментарии рядом с кнопкой, чтобы следующий не искал «почему лупа»).
4. **Результат и прогресс — существующие.** Живой прогресс и `Esc`-отмена приходят из `launchAutopilot`; после завершения появляется `docs/audit/<date>-project-audit.md`. Кнопка не пишет отчёт сама и не дублирует `runFullAuditReport`.
5. **Границы.** Кнопка не импортирует бэклог, не редактирует `docs/roadmap.json`, не запускает аудит автоматически — только по нажатию.

## Точки кода

- `packages/opencode/src/nocowboy/components/prompt-toolbar.tsx` — `NocowboyToolbar`, `LaunchButton` (порядок кнопок и гейты)
- `packages/opencode/src/nocowboy/icons.ts` — реестр `icons` (глиф `audit`, если добавляется)
- `packages/opencode/src/cli/cmd/tui/context/i18n-catalog.ts` — hint-ключи кнопки (RU/EN); `audit.runStarted` уже есть
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/autopilot-row.tsx` — `launchAutopilot`, union `command` уже содержит `project-audit`
- `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx` — палитровое действие `project.audit` (паритет поведения)
- `packages/opencode/test/cli/tui/headless-harness.tsx`, `test/cli/tui/audit-button.test.tsx` — образец headless-теста реального шелла

## AC

- [ ] Кнопка Audit видна в панели на домашнем экране и в сессии (общий `NocowboyToolbar` — одна реализация, не две).
- [ ] Нажатие отправляет `session.command { command: "project-audit" }` через `launchAutopilot` — тест headless на реальном шелле с перехватом вызова SDK; палитра и кнопка дают идентичный вызов.
- [ ] Кнопка выключена, пока идёт turn, и пока активен roadmap-прогон; `disabledHint` называет причину. Включённая кнопка не «висит»: pending-состояние показывает stop-квадрат, как у остальных запусков.
- [ ] После завершения прогон пишет `docs/audit/<date>-project-audit.md` (существующий тест `test/nocowboy/audit/full-report.test.ts` не меняется и остаётся зелёным).
- [ ] Новые строки покрыты RU/EN: `test/nocowboy/i18n-coverage.test.ts` и `test/nocowboy/contracts/04-i18n.contract.test.ts` зелёные.
- [ ] `cd packages/opencode && bun run test test/cli/tui/prompt-toolbar-audit.test.tsx test/cli/tui/audit-button.test.tsx` (первый — новый) и `bun run typecheck` зелёные.

**Priority:** P1

**Version при импорте:** v1.29.0

## Связь

`audit-button` (v1.25.0, done — палитровое действие и отчёт), `audit-terminology` (v1.27.0 — переименование `audit` → `project-audit`), `prompt-toolbar` (общая панель дома и сессии), `harness-mcp-client-recovery` (независимый дефект MCP-клиента).
