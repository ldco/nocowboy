# Severity-маршрутизация эскалации блокеров

Блокер агента раньше выражался только статусом `BLOCKED` или
`DONE_WITH_CONCERNS`. Этого хватает, чтобы не врать о готовности, но не хватает,
чтобы понять **кого будить и насколько срочно**: несколько задач, упёршихся в
блокеры разной важности, выглядели одинаково.

Теперь остановка на блокере создаёт структурную запись эскалации с серьёзностью,
источником, причиной и адресатом. Запись персистентна в NUTAUSIK, переживает
сессию через handoff и видна человеку в сайдбаре.

## Тип

```ts
Escalation {
  id: string
  severity: "P0" | "P1" | "P2"
  source: { agent: string; taskID: string | null }
  reason: string
  target: string
  channel: "human" | "review" | "backlog"
  blocking: boolean
  createdAt: string
  ack: boolean
  ackedAt: string | null
}
```

`target` — адресат; по умолчанию выбирается маршрутом (`human`, `reviewer`,
`backlog`), но может быть передан явно.

## Маршрут по severity

| Severity | Канал | Поведение |
|----------|-------|-----------|
| P0 | `human` | Блокирующий prompt человеку; в автономном прогоне (нет человека) запись остаётся открытой, агент не ждёт. |
| P1 | `review` | Очередь на ревью/следующий шаг, прогон не блокируется. |
| P2 | `backlog` | Запись в backlog/notes, прогон не прерывается. |

Маршрут живёт в `routeEscalation()` (`packages/nutausik/src/service/escalation.ts`)
и является единственным источником истины: и MCP-инструмент, и handoff, и TUI
читают одно и то же поле `channel`.

## Инструменты

- `escalate` (`packages/opencode/src/tool/escalate.ts`) — агентский инструмент.
  Для P0 при наличии человека показывает блокирующий вопрос; при выборе
  «Acknowledge» запись снимается. При отсутствии человека (субагент,
  autopilot/roadmap) запись остаётся открытой и агент не ждёт.
- `nutausik_escalate`, `nutausik_escalation_list`, `nutausik_escalation_ack` —
  MCP-инструменты поверх того же сервиса.
- `ack` снимает запись; повторный вызов идемпотентен и возвращает
  `alreadyAcked: true` без изменения `ackedAt`.

`BLOCKED` без эскалации остаётся валидным статусом, но автономные роли
(worker, autopilot) обязаны вызвать `escalate` перед остановкой — это записано в
их промптах.

## Handoff

`nutausik_handoff_load` компонует открытые эскалации в момент чтения, а не
фиксирует снимок при сохранении:

```json
{
  "session_id": "...",
  "summary": "...",
  "escalations": [ { "id": "...", "severity": "P0", "...": "..." } ],
  "open_escalations": 1
}
```

Поэтому handoff следующей сессии всегда показывает актуальный список блокеров.
Активированные (`ack`) записи в него не попадают.

## TUI

`EscalationRow` (`packages/opencode/src/nocowboy/cli/cmd/tui/component/escalation-row.tsx`)
— одна строка в сайдбаре: `⚑ 2 open · P0 1 · P1 1`, цвет по самой серьёзной
эскалации. Отдельного экрана нет; данные читаются через общий MemoryAdapter и
обновляются опросом.

## Хранение

Таблица `escalations` в NUTAUSIK (schema v38), доступ через
`packages/nutausik/src/service/escalation.ts`. Транспорт — существующий MCP
клиент; второго пути персистентности нет.

## Verification

- `bun run test escalation` в `packages/opencode` — создание/чтение, три ветки
  маршрута, идемпотентный ack.
- `bun run test handoff-escalation` в `packages/opencode` — handoff включает
  открытые эскалации.
- Существующие тесты `BLOCKED`-статусов остаются зелёными.
