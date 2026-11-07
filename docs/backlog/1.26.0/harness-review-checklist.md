# Harness review checklist

> Релиз v1.26.0. Broad expertise — это не «reviewer умный», а чеклист, выбранный по изменённым путям.

## Контекст

Reviewer-промпт (`agent/prompt/reviewer.ru.txt`) требует проверять Bug / Performance /
Security / Clarity / Tests, но не говорит, **что именно** смотреть в этом diff.
Audit-домены 1.26.0 проверяют всю кодовую базу, а не конкретный item. В результате
auth-изменение и миграция БД ревьюятся одинаково общими словами.

Требование видео про широкий кругозор — это не «знать всё», а уметь выбрать
правильный домен проверки для конкретного изменения.

## Что делает

- Строит checklist из:
  - изменённых путей (`auth/`, `crypto/`, `db/`, `migration`, `api/`, `ui/`, `ci/`,
    `.github/`, `Dockerfile`, `package.json`/lock, public exports);
  - `risk`-тегов item'а (`security`, `data`, `ui`, `infra`, `deps`, `api`);
  - spec/AC, если есть.
- Источники checklist — существующие audit-домены, без дублирования правил:
  `audit-domain-security`, `audit-domain-api-db`, `audit-domain-devops`,
  `audit-domain-code-quality`; UI/a11y — из 1.27 `audit-domain-ui-ux` (до него N/A).
- Reviewer-артефакт (`docs/attestations/reviews/<id>.json`) содержит `checklist[]`:
  `id`, `title`, `status` (`pass` | `fail` | `n/a`), `evidence`.
- Все пункты обязательны: `fail` или незаполненный пункт — REJECTED.
- Новый dependency, schema/migration или публичный API/breaking change требует
  отдельного architect sign-off (`docs/attestations/decisions/<id>.json`):
  alternatives, trade-offs, why now, rollback. Без него `finish` не проходит.
- Чеклист не заменяет полный аудит: он только направляет reviewer'а на diff.

## Точки кода

- `packages/opencode/src/agent/prompt/reviewer.ru.txt` / `reviewer.txt`
- новый `packages/opencode/src/nocowboy/roadmap/review-checklist.ts`
- `packages/opencode/src/nocowboy/roadmap/review-artifact.ts`
- `packages/opencode/src/agent/prompt/architect.ru.txt` — decision-артефакт
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — finish-гейт
- тесты: `test/nocowboy/review-checklist.test.ts`, `test/nocowboy/review-artifact.test.ts`

## AC

- Для набора путей выбирается ожидаемый checklist (auth, db, ui, infra, deps, api);
  тест на каждое отображение.
- Reviewer обязан заполнить все пункты; незаполненный/`fail` блокирует APPROVED.
- Новый dependency/schema/public API без architect sign-off не мержится; тест.
- Architect sign-off содержит alternatives/trade-offs/rollback и привязан к tree.
- Чеклист не дублирует audit-правила: ссылается на их id/категории.
- Typecheck/тесты зелёные.

**Priority:** P2

**Version при импорте:** v1.26.0
