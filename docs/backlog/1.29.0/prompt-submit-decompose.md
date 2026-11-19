# prompt/submit: разложить submitInner (319 строк, cyclomatic 47)

## Контекст

`tui-prompt-component-split` вынес отправку сообщения из `prompt/index.tsx` (2300 строк) в `prompt/submit.tsx`. Код перенесён дословно, поэтому файл 427 строк, `createPromptSubmit` 365 строк, `submitInner` 319 строк и cyclomatic complexity 47 — это унаследованный долг, теперь видимый в отдельном файле. Находки записаны в `scripts/audit-structure-baseline.json` с причиной переноса, а не исправлены.

`submitInner` смешивает пять фаз в одной функции: разбор частей промпта, проверка модели/провайдера, создание workspace, вложение файловых частей и саму отправку.

## Что делает

- Разложить `submitInner` по фазам в отдельные функции ≤80 строк и complexity ≤15: `collectParts`, `ensureModel`, `ensureWorkspace`, `sendPrompt`.
- `submit.tsx` привести к ≤200 строк (вынести фазы в `submit-parts.ts`, `submit-send.ts`).
- Поведение отправки не меняется: те же ранние выходы, те же сообщения об ошибке, тот же порядок side effects.
- Убрать соответствующие записи из `audit-structure-baseline.json` (`--prune`).

## Точки кода

- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/submit.tsx`
- `packages/opencode/src/nocowboy/cli/cmd/tui/component/prompt/paste.ts`, `attach.ts` — потребители частей
- `packages/opencode/test/nocowboy/prompt-dismiss-contract.test.ts` — контракт отправки
- `packages/opencode/test/session/prompt-*.test.ts` — поведение отправки

## AC

- [ ] `submit.tsx` ≤200 строк, каждая функция ≤80 строк, complexity ≤15.
- [ ] `bun run scripts/structure-audit.ts` — 0 новых находок по `prompt/submit*`, baseline записи удалены `--prune`.
- [ ] Контракт dismiss и сьюты `test/session/prompt-*.test.ts` зелёные без правки ожиданий.
- [ ] Поведение отправки не изменилось: те же тексты ошибок, тот же порядок ранних выходов.

**Priority:** P2

**Version при импорте:** 1.29.0
