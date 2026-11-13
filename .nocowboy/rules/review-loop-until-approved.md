# Пайплайн идёт по стадиям; `auto` — вход и выход

Правило загружается каждый старт. Оно чинит провал 2026-11-13: `auto` сидел
между каждой парой ролей, и забытая строка `#route:` останавливала цепочку.
Теперь следующая роль выводится из стадии (ADR-022): `#route:` — override, а
роль без директивы переходит к дефолту стадии. Луп ограничен матрицей
переходов и pair-guard, а не промптом хаба.

## Контракт

| Роль | Чем заканчивает ход | Дефолт без директивы |
|---|---|---|
| `architect` | `#route: planner <дизайн + рекомендация>` | `planner` |
| `planner` | `#route: worker <спека + acceptance criteria>` | `worker` |
| `worker` | `#route: reviewer <что сделано + доказательства>` | `reviewer` |
| `reviewer` | `#route: auto <APPROVED\|REJECTED + находки>` | `auto` |
| `auto` | `#route: <architect\|planner\|worker\|reviewer>` или `#route: none` | — (вход/выход) |

- **Следующая роль — из стадии.** Роль, закончившая ход без директивы, переходит
  к дефолту стадии: забытый `#route` не роняет конвейер. Дефолт всегда ведёт в
  спеку или верификатор, поэтому недоделанная работа получает REJECTED, а не
  молчаливый пропуск.
- **Директива — override, матрица валидирует.** Легальные переходы:
  architect→planner/worker/auto, planner→worker/architect/auto,
  worker→reviewer/architect/planner/auto, reviewer→auto/worker. Нелегальный
  переход отбрасывается с тостом и откатывается к дефолту.
- **`auto` — только вход и выход.** Пользователь → первая роль; reviewer →
  `auto` (коммит, статус, следующее решение). В середине пайплайна auto нет.
- **Стоп гарантирован.** `MAX_ROUTE_HOPS = 8` и pair-guard (три одинаковые пары
  подряд или пинг-понг двух ролей) останавливают цепочку видимо.
- **`#route: none`** закрывает цепочку из любой роли; **`#route: auto`** —
  эскалация в хаб, когда ситуация не по матрице.

## Цикл фичи

`auto → architect → planner → worker → reviewer → auto`

- APPROVED: `auto` коммитит, обновляет статус, при работе по роадмапу ведёт
  пункт через `worktree review` → `worktree finish` → `roadmap_audit` → `done`.
- REJECTED: `reviewer` сам пишет `#route: worker` с находками (легальный
  override), либо `#route: auto` — тогда хаб решает.
- Нужен дизайн или план в середине работы: роль пишет `#route: architect` или
  `#route: planner` (легальные override).

## Проверка

- `bun test test/session/prompt.test.ts -t handoff` — роль без директивы
  переходит к дефолту стадии; reviewer → `auto`.
- Юнит-тесты `pipelineDefault`, `classifyPipelineTransition`, `routeLoop` в
  `test/nocowboy/session-router.test.ts`.
- Признак нарушения: цепочка остановилась и ждёт ручного «continue», или роль
  обошла матрицу переходов.
